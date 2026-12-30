import type { IncomingMessage, ServerResponse } from "node:http";
import {
  ANIMATICA_SOURCE_FILE_PATTERN,
  applyCommand,
  FRAMES_COUNT_MAX,
  FRAMES_COUNT_MIN,
  FRAMES_SIZE_MAX,
  FRAMES_SIZE_MIN,
  FRAMES_SPEED_MAX,
  FRAMES_SPEED_MIN,
  FRAMES_SUBJECT_MAX_CHARS,
  FramesKindSchema,
  framesLengthMs,
  framesTimingForCount,
  makePictureId,
  SCENE_ART_FIELD_MAX_CHARS,
  type PictureSubject,
  type ReplaceTarget,
  type SceneStore,
} from "@slotbench/animatica-document";
import { MotionDocument } from "@slotbench/motion";
import { Id, SceneAnimation, SymbolId, VariantRef } from "@slotbench/scene";
import type { Connect } from "vite";
import { z } from "zod";
import { sceneStoreAddress } from "../src/storage.ts";
import { buildSheetFromSource } from "./frames-sheet.ts";
import { jsonOf, sha256Buffer, Unavailable } from "./json-file.ts";
import {
  createPictureMakerService,
  type PictureMakerService,
} from "./picture-maker.ts";
import { sniffPictureMediaType } from "./pictures.ts";
import type { SceneFolderStore } from "./scene-folder.ts";

export const pictureMakerAddress = "/picture-maker";

function hasFramesSource(
  store: SceneStore,
): store is Pick<SceneFolderStore, "readFramesSource"> & SceneStore {
  return (
    "readFramesSource" in store && typeof store.readFramesSource === "function"
  );
}

type Answer =
  | {
      readonly kind: "json";
      readonly status: number;
      readonly body: object;
    }
  | {
      readonly kind: "image";
      readonly contentType: "image/png" | "image/webp";
      readonly status: number;
      readonly body: Uint8Array;
    };

const refused = (status: number, message: string): Answer => ({
  kind: "json",
  status,
  body: { ok: false, why: "refused", message },
});

/** Maximum accepted request body size in bytes (16 MB). */
export const LARGEST_BODY_BYTES = 16_000_000;
/** Maximum milliseconds to wait for a request body to finish arriving. */
export const LONGEST_WAIT_MS = 10_000;

const pictureSubjectSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("element"), id: Id }),
  z.strictObject({ kind: z.literal("symbol"), id: SymbolId }),
  z.strictObject({ kind: z.literal("scene") }),
]);

const replaceTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("element"), id: Id }),
  z.strictObject({ kind: z.literal("symbol"), id: SymbolId }),
]);

const fittedSchema = SceneAnimation.shape.fitted;

const saveAnimationsSchema = z.strictObject({
  revision: z.string().min(1),
  motion: MotionDocument.optional(),
  pictures: z.array(Id),
  fitted: fittedSchema,
  keepPictures: z.array(Id).optional(),
});

const base64String = z
  .string()
  .min(1)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/);

const newFramesRecordJsonSchema = z.strictObject({
  kind: FramesKindSchema,
  subject: z.string().trim().min(1).max(FRAMES_SUBJECT_MAX_CHARS),
  art: z.strictObject({
    style: z.string().trim().min(1).max(SCENE_ART_FIELD_MAX_CHARS),
  }),
  seed: z.number().int().min(0).max(0xffffffff),
  count: z.number().int().min(FRAMES_COUNT_MIN).max(FRAMES_COUNT_MAX),
  size: z.number().int().min(FRAMES_SIZE_MIN).max(FRAMES_SIZE_MAX),
  sourcePngBase64: base64String.optional(),
  source: z.strictObject({
    file: z.string().regex(ANIMATICA_SOURCE_FILE_PATTERN).optional(),
    frames: z.number().int().min(1).max(64),
    columns: z.number().int().min(1).max(64),
    frameWidth: z.number().int().min(1).max(4096),
    frameHeight: z.number().int().min(1).max(4096),
    maxVisibleSide: z.number().int().min(1).max(4096),
  }),
});

const addPicturesJsonSchema = z.strictObject({
  revision: z.string().min(1),
  pictures: z
    .array(
      z.strictObject({
        subject: pictureSubjectSchema,
        pngBase64: base64String,
        expectedSize: z
          .strictObject({
            width: z.number().int().positive(),
            height: z.number().int().positive(),
          })
          .optional(),
        deliveryFormat: z.enum(["png", "webp"]).optional(),
        framesRecord: newFramesRecordJsonSchema.optional(),
      }),
    )
    .min(1)
    .max(64),
  motion: MotionDocument.optional(),
  fitted: fittedSchema.optional(),
  keepPictures: z.array(Id).optional(),
});

const replacePictureJsonSchema = z.strictObject({
  revision: z.string().min(1),
  target: replaceTargetSchema,
  expectedPictureId: Id,
  pngBase64: base64String.optional(),
  restore: z
    .strictObject({
      variant: VariantRef,
      pngBase64: base64String.optional(),
    })
    .optional(),
  keepPictures: z.array(Id).optional(),
});

const rebuildFramesJsonSchema = z.strictObject({
  revision: z.string().min(1),
  clipId: Id,
  count: z.number().int().min(FRAMES_COUNT_MIN).max(FRAMES_COUNT_MAX),
  size: z.number().int().min(FRAMES_SIZE_MIN).max(FRAMES_SIZE_MAX),
  fps: z.number().int().min(FRAMES_SPEED_MIN).max(FRAMES_SPEED_MAX).optional(),
  keepPictures: z.array(Id).optional(),
});

const pmStartSchema = z.strictObject({
  kind: FramesKindSchema,
  clipName: z.string().max(120),
  subject: z.string().max(FRAMES_SUBJECT_MAX_CHARS),
  style: z.string().max(SCENE_ART_FIELD_MAX_CHARS),
  forEffectId: Id.optional(),
});

const pmRunIdSchema = z.strictObject({
  runId: z.uuid(),
});

const pmRetrySchema = z.strictObject({
  runId: z.uuid(),
  index: z.number().int().min(0).max(3),
});

const pmKeepSchema = z.strictObject({
  runId: z.uuid(),
  index: z.number().int().min(0).max(3),
  revision: z.string().min(1),
  clipName: z.string().max(120).optional(),
  keepPictures: z.array(Id).optional(),
});

const pmPreviewRoute = new RegExp(
  `^${pictureMakerAddress}/runs/([0-9a-f-]{36})/versions/([0-3])\\.webp$`,
);

const pictureReadRoute = new RegExp(
  `^${sceneStoreAddress}/pictures/([a-zA-Z0-9][a-zA-Z0-9_-]*)$`,
);

function decodeBase64(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, "base64"));
}

function parsePositiveIntHeader(
  value: string | undefined,
): number | undefined | "invalid" {
  if (value === undefined) return undefined;
  if (!/^[1-9][0-9]{0,4}$/.test(value)) return "invalid";
  return Number(value);
}

function parseKeepPicturesHeader(
  value: string | undefined,
): readonly string[] | undefined | "invalid" {
  if (value === undefined || value === "") return undefined;
  const parts = value.split(",");
  for (const part of parts) {
    if (!Id.safeParse(part).success) return "invalid";
  }
  return parts;
}

function singleHeader(
  request: IncomingMessage,
  name: string,
): string | undefined {
  const values = request.headersDistinct[name];
  if (!values || values.length !== 1) return undefined;
  return values[0];
}

function refusalStatus(
  why: "changed-on-disk" | "picture-changed" | "refused",
): number {
  return why === "refused" ? 422 : 409;
}

/** Serves the scene store and picture maker to Animatica's own page over fixed local routes. */
export function endpoint(
  store: SceneStore,
  report: (error: Error) => void,
  pictureMaker?: PictureMakerService,
): (
  request: IncomingMessage,
  response: ServerResponse,
  next: Connect.NextFunction,
) => void {
  const maker =
    pictureMaker ?? createPictureMakerService({ store, origin: undefined });
  return (request, response, next) => {
    const url = request.url ?? "";
    const isSceneStore =
      url === sceneStoreAddress ||
      url.startsWith(`${sceneStoreAddress}/`) ||
      url.startsWith(`${sceneStoreAddress}?`);
    const isPictureMaker =
      url === pictureMakerAddress ||
      url.startsWith(`${pictureMakerAddress}/`) ||
      url.startsWith(`${pictureMakerAddress}?`);
    if (!isSceneStore && !isPictureMaker) {
      next();
      return;
    }

    answer(request, store, maker)
      .catch((reason: unknown) => {
        const error =
          reason instanceof Error ? reason : new Error(String(reason));
        report(error);
        return refused(
          500,
          error instanceof Unavailable
            ? error.message
            : "The studio's server failed. Its terminal says why.",
        );
      })
      .then((result) => {
        if (result.kind === "image") {
          response.writeHead(result.status, {
            "content-type": result.contentType,
            "cache-control": "no-store",
            ...(request.complete ? {} : { connection: "close" }),
          });
          response.end(Buffer.from(result.body));
        } else {
          response.writeHead(result.status, {
            "content-type": "application/json",
            "cache-control": "no-store",
            ...(request.complete ? {} : { connection: "close" }),
          });
          response.end(JSON.stringify(result.body));
        }
      }, next);
  };
}

async function answer(
  request: IncomingMessage,
  store: SceneStore,
  maker: PictureMakerService,
): Promise<Answer> {
  // Node keeps the first of two Host headers; reject duplicates.
  if (request.headersDistinct["host"]?.length !== 1) {
    return refused(403, "A request names one host.");
  }
  const { host = "", origin } = request.headers;
  const port = request.socket.localPort;
  if (
    port === undefined ||
    (host !== `127.0.0.1:${port.toString()}` &&
      host !== `localhost:${port.toString()}`)
  ) {
    return refused(403, "Open Animatica at the address that it printed.");
  }

  const reads = request.method === "GET";
  if (origin !== `http://${host}` && !(reads && origin === undefined)) {
    return refused(403, "Only Animatica's own page can use its scene.");
  }

  const url = request.url ?? "";

  // Route 1: /scene-store (GET open, PUT saveAnimations)
  if (url === sceneStoreAddress) {
    if (reads) {
      return { kind: "json", status: 200, body: await store.open() };
    }
    if (request.method !== "PUT") {
      return refused(405, "The scene can be read and saved.");
    }
    const contentType = mediaType(request);
    if (contentType !== "application/json") {
      return refused(415, "Send the animations as JSON.");
    }
    const received = await bodyBytesOf(request);
    if (!("bytes" in received)) return received;
    const parsed = saveAnimationsSchema.safeParse(
      jsonOf(received.bytes.toString("utf8")),
    );
    if (!parsed.success) {
      return refused(
        400,
        "Send the revision, motion, pictures and fitted records, and nothing else.",
      );
    }
    const saved = await store.saveAnimations({
      revision: parsed.data.revision,
      motion: parsed.data.motion,
      pictures: parsed.data.pictures,
      fitted: parsed.data.fitted,
      ...(parsed.data.keepPictures !== undefined
        ? { keepPictures: parsed.data.keepPictures }
        : {}),
    });
    if (saved.ok) return { kind: "json", status: 200, body: saved };
    return { kind: "json", status: refusalStatus(saved.why), body: saved };
  }

  // Route 2: GET /scene-store/pictures/<id>
  const picMatch = pictureReadRoute.exec(url);
  if (picMatch) {
    if (!reads) {
      return refused(405, "A stored picture can only be read here.");
    }
    const pictureId = picMatch[1];
    if (!pictureId) {
      return refused(404, "Picture was not found.");
    }
    try {
      const bytes = await store.readPicture(pictureId);
      return {
        kind: "image",
        contentType: sniffPictureMediaType(bytes),
        status: 200,
        body: bytes,
      };
    } catch (error) {
      if (error instanceof Unavailable && error.reason === "not-found") {
        return refused(404, error.message);
      }
      throw error;
    }
  }

  // Route 3: POST /scene-store/pictures (application/json or image/png)
  if (url === `${sceneStoreAddress}/pictures`) {
    if (request.method !== "POST") {
      return refused(405, "Add pictures with POST.");
    }
    const contentType = mediaType(request);
    if (contentType === "image/png") {
      return handleRawAddPicture(request, store);
    }
    if (contentType !== "application/json") {
      return refused(415, "Send pictures as JSON or image/png.");
    }
    const received = await bodyBytesOf(request);
    if (!("bytes" in received)) return received;
    const parsed = addPicturesJsonSchema.safeParse(
      jsonOf(received.bytes.toString("utf8")),
    );
    if (!parsed.success) {
      return refused(400, "Send the revision and pictures, and nothing else.");
    }
    const result = await store.addPictures({
      revision: parsed.data.revision,
      pictures: parsed.data.pictures.map((p) => ({
        subject: p.subject,
        png: decodeBase64(p.pngBase64),
        ...(p.expectedSize !== undefined
          ? { expectedSize: p.expectedSize }
          : {}),
        ...(p.deliveryFormat !== undefined
          ? { deliveryFormat: p.deliveryFormat }
          : {}),
        ...(p.framesRecord !== undefined
          ? {
              framesRecord: {
                kind: p.framesRecord.kind,
                subject: p.framesRecord.subject,
                art: p.framesRecord.art,
                seed: p.framesRecord.seed,
                count: p.framesRecord.count,
                size: p.framesRecord.size,
                ...(p.framesRecord.sourcePngBase64 !== undefined
                  ? { sourcePng: decodeBase64(p.framesRecord.sourcePngBase64) }
                  : {}),
                source: {
                  ...(p.framesRecord.source.file !== undefined
                    ? { file: p.framesRecord.source.file }
                    : {}),
                  frames: p.framesRecord.source.frames,
                  columns: p.framesRecord.source.columns,
                  frameWidth: p.framesRecord.source.frameWidth,
                  frameHeight: p.framesRecord.source.frameHeight,
                  maxVisibleSide: p.framesRecord.source.maxVisibleSide,
                },
              },
            }
          : {}),
      })),
      ...(parsed.data.motion !== undefined
        ? { motion: parsed.data.motion }
        : {}),
      ...(parsed.data.fitted !== undefined
        ? { fitted: parsed.data.fitted }
        : {}),
      ...(parsed.data.keepPictures !== undefined
        ? { keepPictures: parsed.data.keepPictures }
        : {}),
    });
    if (result.ok) return { kind: "json", status: 200, body: result };
    return { kind: "json", status: refusalStatus(result.why), body: result };
  }

  // Route 4: PUT /scene-store/replace-picture (application/json or image/png)
  if (url === `${sceneStoreAddress}/replace-picture`) {
    if (request.method !== "PUT") {
      return refused(405, "Replace a picture with PUT.");
    }
    const contentType = mediaType(request);
    if (contentType === "image/png") {
      return handleRawReplacePicture(request, store);
    }
    if (contentType !== "application/json") {
      return refused(415, "Send a replacement picture as JSON or image/png.");
    }
    const received = await bodyBytesOf(request);
    if (!("bytes" in received)) return received;
    const parsed = replacePictureJsonSchema.safeParse(
      jsonOf(received.bytes.toString("utf8")),
    );
    if (!parsed.success) {
      return refused(
        400,
        "Send the revision, target, expected picture and PNG or restore data, and nothing else.",
      );
    }
    const result = await store.replacePicture({
      revision: parsed.data.revision,
      target: parsed.data.target,
      expectedPictureId: parsed.data.expectedPictureId,
      ...(parsed.data.pngBase64 !== undefined
        ? { png: decodeBase64(parsed.data.pngBase64) }
        : {}),
      ...(parsed.data.restore !== undefined
        ? {
            restore: {
              variant: parsed.data.restore.variant,
              ...(parsed.data.restore.pngBase64 !== undefined
                ? { png: decodeBase64(parsed.data.restore.pngBase64) }
                : {}),
            },
          }
        : {}),
      ...(parsed.data.keepPictures !== undefined
        ? { keepPictures: parsed.data.keepPictures }
        : {}),
    });
    if (result.ok) return { kind: "json", status: 200, body: result };
    return { kind: "json", status: refusalStatus(result.why), body: result };
  }

  // Route 5: POST /scene-store/frames/rebuild (rebuilds a frames sheet from its saved source)
  if (url === `${sceneStoreAddress}/frames/rebuild`) {
    if (request.method !== "POST") {
      return refused(405, "Rebuild a frames sheet with POST.");
    }
    if (mediaType(request) !== "application/json") {
      return refused(415, "Send the frames rebuild settings as JSON.");
    }
    if (!hasFramesSource(store)) {
      return refused(501, "This scene store does not keep frames sources.");
    }
    const received = await bodyBytesOf(request);
    if (!("bytes" in received)) return received;
    const parsed = rebuildFramesJsonSchema.safeParse(
      jsonOf(received.bytes.toString("utf8")),
    );
    if (!parsed.success) {
      return refused(
        400,
        "Send the revision, clipId, count and size, and nothing else.",
      );
    }
    const opened = await store.open();
    if (opened.revision !== parsed.data.revision) {
      return {
        kind: "json",
        status: 409,
        body: {
          ok: false,
          why: "changed-on-disk",
          message:
            "The scene changed on disk while Animatica was open. Reload to see it.",
        },
      };
    }
    const clip = opened.motion?.clips.find(
      (c) => c.id === parsed.data.clipId && c.kind === "frames",
    );
    if (!clip || clip.kind !== "frames") {
      return refused(422, "That frames clip was not found.");
    }
    const source = await store.readFramesSource(clip.sheet);
    if (!source) {
      return refused(
        422,
        "This clip's original pictures are missing, so only Speed can be changed.",
      );
    }
    const timing =
      parsed.data.count !== clip.count
        ? framesTimingForCount(clip, parsed.data.count)
        : {
            count: clip.count,
            fps: parsed.data.fps ?? clip.fps,
            length: framesLengthMs(clip.count, parsed.data.fps ?? clip.fps),
          };
    const built = await buildSheetFromSource({
      kind: source.record.kind,
      sourcePng: source.sourcePng,
      sourceMeta: source.record.source,
      count: timing.count,
      size: parsed.data.size,
      fps: timing.fps,
    });
    const nextSheetId = makePictureId(
      { kind: "scene" },
      sha256Buffer(built.storedPng),
    );
    const updated = applyCommand(opened.motion, {
      kind: "update-frames-clip",
      clipId: clip.id,
      sheet: nextSheetId,
      count: built.count,
      columns: built.columns,
      fps: built.fps,
      length: timing.length,
    });
    if (!updated.ok) {
      return refused(422, updated.message);
    }
    const result = await store.addPictures({
      revision: parsed.data.revision,
      pictures: [
        {
          subject: { kind: "scene" },
          png: built.storedPng,
          deliveryFormat: "webp",
          framesRecord: {
            kind: source.record.kind,
            subject: source.record.subject,
            art: source.record.art,
            seed: source.record.seed,
            count: built.count,
            size: built.effectiveSize,
            source: source.record.source,
          },
        },
      ],
      motion: updated.motion,
      fitted: opened.scene.animation?.fitted ?? [],
      ...(parsed.data.keepPictures !== undefined
        ? { keepPictures: parsed.data.keepPictures }
        : {}),
    });
    if (result.ok) return { kind: "json", status: 200, body: result };
    return { kind: "json", status: refusalStatus(result.why), body: result };
  }

  // Picture maker routes (all under the same Host/Origin/method/size/form checks)
  if (
    url === pictureMakerAddress ||
    url.startsWith(`${pictureMakerAddress}/`) ||
    url.startsWith(`${pictureMakerAddress}?`)
  ) {
    return answerPictureMaker(request, url, maker);
  }

  return refused(
    404,
    "Animatica has one scene folder, and a request cannot name a path.",
  );
}

async function answerPictureMaker(
  request: IncomingMessage,
  url: string,
  maker: PictureMakerService,
): Promise<Answer> {
  const reads = request.method === "GET";
  const parsedUrl = new URL(url, "http://127.0.0.1");
  const pathname = parsedUrl.pathname;

  if (pathname === `${pictureMakerAddress}/state`) {
    if (!reads) return refused(405, "Read picture maker state with GET.");
    const knownRunId = parsedUrl.searchParams.get("runId") ?? undefined;
    if (knownRunId !== undefined && !z.uuid().safeParse(knownRunId).success) {
      return refused(400, "Invalid run id.");
    }
    return {
      kind: "json",
      status: 200,
      body: await maker.getState(knownRunId),
    };
  }

  const previewMatch = pmPreviewRoute.exec(pathname);
  if (previewMatch) {
    if (!reads) return refused(405, "Read candidate pictures with GET.");
    const runId = previewMatch[1];
    const idx = Number(previewMatch[2]);
    if (!runId || !Number.isInteger(idx)) {
      return refused(404, "Version picture was not found.");
    }
    const bytes = maker.readCandidatePreview(runId, idx);
    if (!bytes) return refused(404, "Version picture was not found.");
    return {
      kind: "image",
      contentType: "image/webp",
      status: 200,
      body: bytes,
    };
  }

  if (request.method !== "POST") {
    return refused(405, "Use POST for picture maker actions.");
  }
  if (mediaType(request) !== "application/json") {
    return refused(415, "Send picture maker requests as JSON.");
  }
  const received = await bodyBytesOf(request);
  if (!("bytes" in received)) return received;
  const rawJson = jsonOf(received.bytes.toString("utf8"));

  if (pathname === `${pictureMakerAddress}/start`) {
    const parsed = pmStartSchema.safeParse(rawJson);
    if (!parsed.success) {
      return refused(
        400,
        "Send kind, clipName, subject and style within their limits, and nothing else.",
      );
    }
    const res = await maker.start({
      kind: parsed.data.kind,
      clipName: parsed.data.clipName,
      subject: parsed.data.subject,
      style: parsed.data.style,
      ...(parsed.data.forEffectId !== undefined
        ? { forEffectId: parsed.data.forEffectId }
        : {}),
    });
    if (res.ok) return { kind: "json", status: 200, body: res };
    const status = res.why === "busy" ? 409 : res.why === "away" ? 503 : 400;
    return { kind: "json", status, body: res };
  }

  if (pathname === `${pictureMakerAddress}/stop`) {
    const parsed = pmRunIdSchema.safeParse(rawJson);
    if (!parsed.success) return refused(400, "Send the runId.");
    const res = maker.stop(parsed.data.runId);
    return { kind: "json", status: res.ok ? 200 : 404, body: res };
  }

  if (pathname === `${pictureMakerAddress}/resume`) {
    const parsed = pmRunIdSchema.safeParse(rawJson);
    if (!parsed.success) return refused(400, "Send the runId.");
    const res = await maker.resume(parsed.data.runId);
    if (res.ok) return { kind: "json", status: 200, body: res };
    const status =
      res.why === "busy"
        ? 409
        : res.why === "away"
          ? 503
          : res.why === "not-found"
            ? 404
            : 400;
    return { kind: "json", status, body: res };
  }

  if (pathname === `${pictureMakerAddress}/retry`) {
    const parsed = pmRetrySchema.safeParse(rawJson);
    if (!parsed.success)
      return refused(400, "Send the runId and version index.");
    const res = await maker.retry(parsed.data.runId, parsed.data.index);
    if (res.ok) return { kind: "json", status: 200, body: res };
    const status =
      res.why === "busy"
        ? 409
        : res.why === "away"
          ? 503
          : res.why === "not-found"
            ? 404
            : 400;
    return { kind: "json", status, body: res };
  }

  if (pathname === `${pictureMakerAddress}/discard`) {
    const parsed = z
      .strictObject({ runId: z.uuid().optional() })
      .safeParse(rawJson);
    if (!parsed.success) return refused(400, "Send an optional runId.");
    return {
      kind: "json",
      status: 200,
      body: maker.discard(parsed.data.runId),
    };
  }

  if (pathname === `${pictureMakerAddress}/keep`) {
    const parsed = pmKeepSchema.safeParse(rawJson);
    if (!parsed.success) {
      return refused(
        400,
        "Send runId, index, revision and optional clipName, and nothing else.",
      );
    }
    const res = await maker.keep({
      runId: parsed.data.runId,
      index: parsed.data.index,
      revision: parsed.data.revision,
      ...(parsed.data.clipName !== undefined
        ? { clipName: parsed.data.clipName }
        : {}),
      ...(parsed.data.keepPictures !== undefined
        ? { keepPictures: parsed.data.keepPictures }
        : {}),
    });
    if (res.ok) return { kind: "json", status: 200, body: res };
    const status =
      res.why === "not-found" ? 404 : res.why === "refused" ? 422 : 409;
    return { kind: "json", status, body: res };
  }

  return refused(404, "Unknown picture maker route.");
}

async function handleRawAddPicture(
  request: IncomingMessage,
  store: SceneStore,
): Promise<Answer> {
  const revision = singleHeader(request, "x-animatica-revision");
  const subjectKind = singleHeader(request, "x-animatica-subject-kind");
  const subjectId = singleHeader(request, "x-animatica-subject-id");
  const expectedWidth = parsePositiveIntHeader(
    singleHeader(request, "x-animatica-expected-width"),
  );
  const expectedHeight = parsePositiveIntHeader(
    singleHeader(request, "x-animatica-expected-height"),
  );
  const keepPictures = parseKeepPicturesHeader(
    singleHeader(request, "x-animatica-keep-pictures"),
  );
  if (
    !revision ||
    expectedWidth === "invalid" ||
    expectedHeight === "invalid" ||
    (expectedWidth === undefined) !== (expectedHeight === undefined) ||
    keepPictures === "invalid"
  ) {
    return refused(400, "Invalid picture upload headers.");
  }
  const subjectCandidate =
    subjectKind === "scene"
      ? { kind: "scene" }
      : { kind: subjectKind, id: subjectId };
  const parsedSubject = pictureSubjectSchema.safeParse(subjectCandidate);
  if (!parsedSubject.success) {
    return refused(400, "Invalid picture subject headers.");
  }
  const subject: PictureSubject = parsedSubject.data;

  const received = await bodyBytesOf(request);
  if (!("bytes" in received)) return received;

  const result = await store.addPictures({
    revision,
    pictures: [
      {
        subject,
        png: new Uint8Array(received.bytes),
        ...(expectedWidth !== undefined && expectedHeight !== undefined
          ? { expectedSize: { width: expectedWidth, height: expectedHeight } }
          : {}),
      },
    ],
    ...(keepPictures !== undefined ? { keepPictures } : {}),
  });
  if (result.ok) return { kind: "json", status: 200, body: result };
  return { kind: "json", status: refusalStatus(result.why), body: result };
}

async function handleRawReplacePicture(
  request: IncomingMessage,
  store: SceneStore,
): Promise<Answer> {
  const revision = singleHeader(request, "x-animatica-revision");
  const targetKind = singleHeader(request, "x-animatica-target-kind");
  const targetId = singleHeader(request, "x-animatica-target-id");
  const expectedPictureId = singleHeader(
    request,
    "x-animatica-expected-picture",
  );
  const keepPictures = parseKeepPicturesHeader(
    singleHeader(request, "x-animatica-keep-pictures"),
  );
  if (
    !revision ||
    !expectedPictureId ||
    !Id.safeParse(expectedPictureId).success ||
    keepPictures === "invalid"
  ) {
    return refused(400, "Invalid picture replacement headers.");
  }
  const parsedTarget = replaceTargetSchema.safeParse({
    kind: targetKind,
    id: targetId,
  });
  if (!parsedTarget.success) {
    return refused(400, "Invalid picture target headers.");
  }
  const target: ReplaceTarget = parsedTarget.data;

  const received = await bodyBytesOf(request);
  if (!("bytes" in received)) return received;

  const result = await store.replacePicture({
    revision,
    target,
    expectedPictureId,
    png: new Uint8Array(received.bytes),
    ...(keepPictures !== undefined ? { keepPictures } : {}),
  });
  if (result.ok) return { kind: "json", status: 200, body: result };
  return { kind: "json", status: refusalStatus(result.why), body: result };
}

function mediaType(request: IncomingMessage): string | undefined {
  return request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
}

/** Reads the raw request body up to LARGEST_BODY_BYTES within LONGEST_WAIT_MS. */
function bodyBytesOf(
  request: IncomingMessage,
): Promise<{ readonly bytes: Buffer } | Answer> {
  const tooLarge = refused(413, "This request is too large for Animatica.");
  if (Number(request.headers["content-length"]) > LARGEST_BODY_BYTES) {
    return Promise.resolve(tooLarge);
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const end = (result: { readonly bytes: Buffer } | Answer) => {
      clearTimeout(timer);
      request.off("data", take).pause();
      resolve(result);
    };
    const take = (chunk: Buffer) => {
      size += chunk.length;
      if (size > LARGEST_BODY_BYTES) end(tooLarge);
      else chunks.push(chunk);
    };
    const timer = setTimeout(() => {
      end(refused(408, "The request did not arrive in time."));
    }, LONGEST_WAIT_MS);
    request.on("data", take);
    request.on("end", () => {
      end({ bytes: Buffer.concat(chunks) });
    });
    request.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}
