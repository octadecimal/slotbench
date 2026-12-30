import 'reflect-metadata';
import { hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException, ConflictException, Controller, Delete, ForbiddenException, Get,
  HttpCode, HttpException, Module, NotFoundException, Param, Post, Req, ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import rateLimit from '@fastify/rate-limit';
import secureSession from '@fastify/secure-session';
import { hash, verify } from '@node-rs/argon2';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Id } from '../../../libs/scenaria/contracts/index.ts';
import type { openDatabase, Snapshot } from '../../../libs/scenaria/persistence/src/index.ts';
import {
  createProject, CreateProject, credentials, listProjects, ownedProject,
  RequestConflict, revoke, sessionAccount, startSession, Username,
} from '../../../libs/scenaria/projects/index.ts';
import { migrateApiDatabase } from './database.ts';
import { revisionController } from './revisions.ts';
import { jobController } from './jobs.ts';
import { conceptController } from './concepts.ts';
import { splitController } from './splits.ts';
import type { LocalDesign } from '../../../libs/scenaria/refinements/index.ts';
import type { CheckModels } from '../../../libs/scenaria/splits/models.ts';
import { refinementController } from './refinements.ts';
import { triesController } from './tries.ts';
import { planningController } from './planning.ts';
import { ideaPlanner, type PlanSources } from '../../../libs/scenaria/planning/service.ts';
import { hostedSignInKey, privateDevGenerationWrites, privateDevWrites, servePrivateDev } from './private-dev.ts';

declare module '@fastify/secure-session' {
  interface SessionData {
    sessionId: string;
    csrf: string;
    recoveredFrom: string;
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    guest: secureSession.Session;
  }
}

const SignIn = z.strictObject({ username: Username, password: z.string().min(1).max(1024) });
const lifetime = 8 * 60 * 60;

function account(tx: Snapshot, req: FastifyRequest) {
  const id = req.session.get('sessionId');
  return id ? sessionAccount(tx, id) : undefined;
}

// Check the session in the same snapshot as the protected read or write.
export function requireAccount(tx: Snapshot, req: FastifyRequest) {
  const current = account(tx, req);
  if (!current) throw new UnauthorizedException();
  return current;
}

function token(session: secureSession.Session) {
  const current = session.get('csrf');
  if (current) return current;
  const csrf = randomBytes(32).toString('base64url');
  session.set('csrf', csrf);
  return csrf;
}

function validCsrf(req: FastifyRequest) {
  // A recovered guest token only supersedes the revoked session it came from.
  const id = req.session.get('sessionId');
  const session = id && req.guest.get('recoveredFrom') !== id ? req.session : req.guest;
  const expected = session.get('csrf');
  const supplied = req.headers['x-csrf-token'];
  if (!expected || typeof supplied !== 'string') return false;
  return Buffer.byteLength(expected) === Buffer.byteLength(supplied)
    && timingSafeEqual(Buffer.from(expected), Buffer.from(supplied));
}

interface ApiOptions {
  localDesign?: LocalDesign;
  localComparison?: boolean;
  localControl?: boolean;
  localMaterialRouting?: boolean;
  /** The worker's check of a workflow's models. With it, the app offers the ways to split a concept. */
  checkModels?: CheckModels;
  /** Grants concept splitting without local model checks (for the hosted private-dev API). */
  splitConcepts?: boolean;
  wholeGame?: boolean;
  /** Only isolated demo launchers enable lighting writes before the reader rollout. */
  sceneLighting?: boolean;
  planSources?: PlanSources;
  localStop?: AbortSignal;
  /** Opt-in: pins new concept jobs to flux-concept/v2 with the grid guide. Defaults to off everywhere. */
  guidedConcepts?: boolean;
  localConceptWorkflow?: (requestId: string) => import('../../../libs/scenaria/contracts/index.ts').Workflow | undefined;
  /** The workflow of every new concept job in a local app. It wins over `guidedConcepts`. */
  localConceptDefault?: import('../../../libs/scenaria/contracts/index.ts').Workflow;
  privateDevRoot?: string;
  privateDevGenerationUser?: string | undefined;
  buildEnabled?: boolean;
  artworkRoot?: string;
  db: ReturnType<typeof openDatabase>;
  origin: string;
  key: Buffer;
}

export async function createApi({
  db, origin, key, artworkRoot, buildEnabled = false, privateDevRoot, privateDevGenerationUser,
  localDesign, localComparison = false, localControl = false, localMaterialRouting = false,
  checkModels, splitConcepts, wholeGame = false, sceneLighting = false, guidedConcepts = false, planSources, localStop,
  localConceptWorkflow, localConceptDefault,
}: ApiOptions) {
  const privateDev = privateDevRoot !== undefined;
  if (sceneLighting && !wholeGame) throw new Error('Scene lighting requires an isolated wholeGame preview');
  if (wholeGame && privateDev) {
    throw new Error('SCENARIA_WHOLE_GAME is only supported in the local app');
  }
  const splits = splitConcepts ?? !!checkModels;
  const generationUser = privateDev ? Username.safeParse(privateDevGenerationUser).data : undefined;
  const canGenerate = (name: string | undefined) => generationUser !== undefined && generationUser === name;
  const canSplit = (name: string) => splits && (!privateDev || canGenerate(name));
  const url = new URL(origin);
  if (url.origin !== origin || (url.protocol !== 'https:' && !origin.startsWith('http://127.0.0.1:'))) {
    throw new Error('Expected an HTTPS origin or a loopback test origin');
  }
  const local = !privateDev && url.hostname === '127.0.0.1';
  function capabilities(name?: string) {
    if (!privateDev) return { ...(localMaterialRouting && { localMaterialRouting: true as const }),
      ...(splits && { splitMethods: true as const }), ...(splits && local && { tighterEdge: true as const }),
      ...(wholeGame && { wholeGame: true as const }),
      ...(sceneLighting && { sceneLighting: true as const }) };
    // Guests only see a pause notice when generation is paused for the whole site.
    const enabled = name === undefined ? generationUser !== undefined : canGenerate(name);
    if (!enabled) return { generationDisabled: true as const };
    return splits && canGenerate(name) ? { splitMethods: true as const } : {};
  }
  const generationWrite = (req: FastifyRequest) => privateDevGenerationWrites.has(req.method + ' ' + req.routeOptions.url);
  // Check hosted generation access in the same snapshot as the mutation.
  function requireCreativeAccount(tx: Snapshot, req: FastifyRequest) {
    const current = requireAccount(tx, req);
    if (privateDev && generationWrite(req) && !canGenerate(current.username)) {
      throw new ServiceUnavailableException('Generation is disabled.');
    }
    return current;
  }
  const trial = localControl ? 'material' : localComparison ? 'appearance' : undefined;
  if ([localDesign, localComparison, localControl].filter(Boolean).length > 1) throw new Error('Use only one local design mode');
  if ((localDesign || trial) && (privateDev || url.hostname !== '127.0.0.1')) {
    throw new Error('Design tests require a local API');
  }
  if (localMaterialRouting && (privateDev || url.hostname !== '127.0.0.1')) {
    throw new Error('Material routing requires a local API');
  }
  if ((localConceptWorkflow || localConceptDefault) && (privateDev || url.hostname !== '127.0.0.1')) {
    throw new Error('Concept workflow overrides require a local API');
  }
  if (checkModels && (privateDev || url.hostname !== '127.0.0.1')) throw new Error('Splitting a concept requires a local API');
  if (wholeGame && (privateDev || url.hostname !== '127.0.0.1')) {
    throw new Error('SCENARIA_WHOLE_GAME is only supported on a local API');
  }
  await migrateApiDatabase(db);
  const adapter = new FastifyAdapter({ bodyLimit: 16 * 1024 });
  const server = adapter.getInstance();
  // A late guest response must never overwrite the cookie issued by a newer login.
  const cookie = { path: '/', secure: true, httpOnly: true, sameSite: 'strict', maxAge: lifetime } as const;
  const guestKey = Buffer.from(hkdfSync('sha256', key, '', 'scenaria-guest', 32));
  await server.register(secureSession, [
    { sessionName: 'session', key, cookieName: '__Host-scenaria', expiry: lifetime, cookie },
    { sessionName: 'guest', key: guestKey, cookieName: '__Host-scenaria-guest', expiry: lifetime, cookie },
  ]);
  // Cover 8192 escaped UTF-16 units and 32 bounded reference IDs.
  // Keep the smaller default limit for sessions and other commands.
  server.addHook('onRoute', route => {
    if (route.method === 'POST' && (route.url === '/plan-idea' || route.url === '/projects/:project/symbols/plan')) {
      // A full plan and 64 supplied symbols may both contain escaped Unicode.
      route.bodyLimit = 512 * 1024;
    }
    if (route.method === 'POST' && ['/projects/:project/refinements', '/projects/:project/splits/repairs'].includes(route.url)) {
      route.bodyLimit = 1024 * 1024;
    }
    if (route.method === 'POST' && ['/projects/:project/jobs', '/projects/:projectId/scene/commands', '/projects/:project/comparisons', '/concepts',
      '/projects/:project/concepts/draft', '/projects/:project/tries/symbol-sheet', '/projects/:project/tries/:jobId/pick'].includes(route.url)) {
      route.bodyLimit = 96 * 1024;
    }
  });
  await server.register(rateLimit, { global: false });
  const byIp = server.createRateLimit({
    max: 30, timeWindow: '1 minute', ...(privateDev && { keyGenerator: hostedSignInKey }),
  });
  const byName = server.createRateLimit({
    max: 6, timeWindow: '1 minute',
    keyGenerator: req => SignIn.parse(req.body).username,
  });
  // Unknown names must also pay the password verification cost.
  const dummyHash = await hash(randomBytes(32));

  @Controller()
  class SessionController {
    @Get('session')
    current(@Req() req: FastifyRequest) {
      const current = db.read(tx => account(tx, req));
      if (current) return { account: current, csrfToken: token(req.session), ...capabilities(current.username) };
      const stale = req.session.get('sessionId');
      if (stale && req.guest.get('recoveredFrom') !== stale) {
        req.guest.regenerate();
        req.guest.set('recoveredFrom', stale);
      }
      return { account: null, csrfToken: token(req.guest), ...capabilities() };
    }

    @Post('session')
    @HttpCode(200)
    async signIn(@Req() req: FastifyRequest) {
      const input = SignIn.safeParse(req.body);
      if (!input.success) throw new BadRequestException();
      for (const check of [byIp, byName]) {
        const attempt = await check(req);
        if (!attempt.isAllowed && attempt.isExceeded) throw new HttpException('Too many attempts', 429);
      }
      const { username, password } = input.data;
      const record = db.read(tx => credentials(tx, username));
      if (!await verify(record?.hash ?? dummyHash, password) || !record) throw new UnauthorizedException();

      const previous = req.session.get('sessionId');
      const id = db.write(tx => {
        if (previous) revoke(tx, previous);
        return startSession(tx, record.id, lifetime);
      });
      req.session.regenerate();
      req.session.set('sessionId', id);
      const current = privateDev ? db.read(tx => requireAccount(tx, req)) : { id: record.id, username };
      return { account: current, csrfToken: token(req.session), ...capabilities(current.username) };
    }

    @Delete('session')
    @HttpCode(204)
    signOut(@Req() req: FastifyRequest) {
      // A delayed Set-Cookie could erase a newer login in another tab.
      // Revoke only the session that accompanied this request.
      const id = req.session.get('sessionId');
      if (id && db.read(tx => sessionAccount(tx, id))) db.write(tx => revoke(tx, id));
    }
  }

  @Controller('projects')
  class ProjectsController {
    @Get()
    list(@Req() req: FastifyRequest) {
      return db.read(tx => listProjects(tx, requireAccount(tx, req).id));
    }

    @Get(':projectId')
    open(@Req() req: FastifyRequest, @Param('projectId') id: string) {
      return db.read(tx => {
        const owner = requireAccount(tx, req);
        const project = Id.safeParse(id).success && ownedProject(tx, owner.id, id);
        if (!project) throw new NotFoundException();
        return project;
      });
    }

    @Post()
    create(@Req() req: FastifyRequest) {
      // Reject unauthenticated requests before validation or writer contention.
      // Recheck inside the write in case the session expired or was revoked.
      db.read(tx => requireAccount(tx, req));
      const input = CreateProject.safeParse(req.body);
      if (!input.success) throw new BadRequestException();
      try {
        return db.write(tx => createProject(tx, requireAccount(tx, req).id, input.data).project);
      } catch (error) {
        if (error instanceof RequestConflict) throw new ConflictException();
        throw error;
      }
    }
  }

  @Module({ controllers: [
    SessionController, ProjectsController, revisionController(db, requireAccount, wholeGame, artworkRoot, sceneLighting),
    jobController(db, artworkRoot, requireCreativeAccount, localDesign, trial, localMaterialRouting, wholeGame, guidedConcepts,
      localConceptDefault, splits && local, splits),
    conceptController(db, privateDev ? generationUser !== undefined : buildEnabled, requireCreativeAccount, checkModels, splits, canSplit, artworkRoot, guidedConcepts,
      localConceptWorkflow, localConceptDefault),
    splitController(db, artworkRoot, requireCreativeAccount, checkModels, splits, local),
    refinementController(db, requireCreativeAccount, localDesign, trial, localMaterialRouting),
    ...(wholeGame ? [
      triesController(db, requireCreativeAccount, wholeGame),
      planningController(req => db.read(tx => { requireAccount(tx, req); }), ideaPlanner(planSources, localStop), db, requireCreativeAccount, artworkRoot),
    ] : []),
  ] })
  class ApiModule {}

  const app = await NestFactory.create(ApiModule, adapter, { logger: false, abortOnError: false });
  app.useSecurityHeaders(privateDev ? {
    contentSecurityPolicy: {
      directives: {
        'img-src': ["'self'", 'data:', 'blob:'],
        'script-src': ["'self'", 'https://static.cloudflareinsights.com/beacon.min.js/'],
      },
    },
  } : undefined);
  server.addHook('onRequest', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
  });
  if (privateDev) servePrivateDev(server, privateDevRoot);
  app.useGlobalGuards({
    canActivate(context) {
      const req = context.switchToHttp().getRequest<FastifyRequest>();
      if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
      if (req.headers.origin !== origin || !validCsrf(req)) {
        throw new ForbiddenException();
      }
      if (privateDev && !privateDevWrites.has(req.method + ' ' + req.routeOptions.url)) {
        const current = db.read(tx => requireAccount(tx, req));
        if (!generationWrite(req) || !canGenerate(current.username)) {
          throw new ServiceUnavailableException('Generation is disabled.');
        }
      }
      return true;
    },
  });
  await app.init();
  return app;
}
