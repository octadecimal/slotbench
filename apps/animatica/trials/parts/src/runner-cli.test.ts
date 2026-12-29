import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { runCli } from "./cli.js";
import {
  createSyntheticStageBServers,
  GEOM_64,
  makeSealedMarksForGeom,
} from "./evaluate-fixture.js";
import { buildJointsJobs, TWELVE_CHARACTERS } from "./fixed-set.js";
import {
  loadManifest,
  runCardJobs,
  saveManifest,
  sha256File,
} from "./runner.js";

const RunnerOutcomeSchema = z
  .object({
    completed: z.array(z.string()),
  })
  .passthrough();

describe("all-12-character CLI card run", () => {
  it("runs all 12 characters through real CLI card commands (cutting, changed, check-marks, joints, parts) and rejects extra joints", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-all12-cli-"));
    const cardStopPath = join(outDir, "card-stop.txt");
    const servers = await createSyntheticStageBServers(GEOM_64);

    const llamaExtraServer = createServer((req, res) => {
      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        let body = "";
        req.on("data", (c) => {
          body += String(c);
        });
        req.on("end", () => {
          const reqObj = z
            .object({
              response_format: z.object({
                json_schema: z.object({
                  schema: z.object({
                    properties: z.object({
                      joints: z.object({
                        items: z.object({
                          properties: z.object({
                            name: z.object({ enum: z.array(z.string()) }),
                          }),
                        }),
                      }),
                    }),
                  }),
                }),
              }),
            })
            .parse(JSON.parse(body));
          const boneNames =
            reqObj.response_format.json_schema.schema.properties.joints.items
              .properties.name.enum;
          const joints = [
            ...boneNames.map((name, idx) => ({
              name,
              x: 200 + idx * 150,
              y: 250 + idx * 100,
            })),
            { name: "Unexpected extra", x: 500, y: 500 },
          ];
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [{ message: { content: JSON.stringify({ joints }) } }],
            }),
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => llamaExtraServer.listen(0, "127.0.0.1", r));
    const extraAddr = llamaExtraServer.address();
    if (!extraAddr || typeof extraAddr === "string") {
      throw new Error("Bad llamaExtra address");
    }
    const llamaExtraUrl = `http://127.0.0.1:${extraAddr.port}`;

    try {
      const manifestPath = join(outDir, "manifest.json");
      const manifest = loadManifest(manifestPath);
      const accepted: Record<string, { try: 1; sha256: string }> = {};
      for (const ch of TWELVE_CHARACTERS) {
        const rel = `stage-a/${ch.id}/finished.png`;
        const abs = join(outDir, rel);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, servers.pngPose);
        const sha = sha256File(abs);
        manifest.entries[`stage-a-${ch.id}`] = {
          jobId: `stage-a-${ch.id}`,
          backend: "comfy",
          status: "completed",
          outputPath: rel,
          sha256: sha,
          seed: ch.baseSeed,
          durationSeconds: 1,
          completedAt: "2026-12-28T22:00:00Z",
        };
        accepted[ch.id] = { try: 1, sha256: sha };
      }
      saveManifest(manifestPath, manifest);
      writeFileSync(
        join(outDir, "accepted.json"),
        JSON.stringify(accepted, null, 2),
      );

      const cliOpts = {
        comfyUrl: servers.comfyUrl,
        llamaUrl: servers.llamaUrl,
        cardStopPath,
        gpuTurnDir: join(outDir, "gpu-turn"),
        editOutputSize: GEOM_64.size,
        silent: true,
      };

      // 1. cutting-pictures (12 finished outlines + 24 cutting poses + 24 cutting outlines = 60)
      const cutOut = await runCli(["cutting-pictures", outDir], cliOpts);
      expect(cutOut.exitCode).toBe(0);
      expect(RunnerOutcomeSchema.parse(cutOut.output).completed).toHaveLength(
        60,
      );

      // 2. changed-pictures (24 changed + 24 outlines = 48)
      const chgOut = await runCli(["changed-pictures", outDir], cliOpts);
      expect(chgOut.exitCode).toBe(0);
      expect(RunnerOutcomeSchema.parse(chgOut.output).completed).toHaveLength(
        48,
      );

      // 3. Seal marks for all 60 poses
      const markIso = new Date().toISOString();
      let markOrder = 0;
      for (const ch of TWELVE_CHARACTERS) {
        writeFileSync(
          join(outDir, `stage-a/${ch.id}/marks.json`),
          JSON.stringify(
            makeSealedMarksForGeom({
              geom: GEOM_64,
              outDir,
              ch,
              imageRelPath: `stage-a/${ch.id}/finished.png`,
              mode: "joints-only",
              markedAt: markIso,
              orderIndex: markOrder++,
            }),
          ),
        );
        for (const cutIdx of [1, 2] as const) {
          writeFileSync(
            join(outDir, `stage-b/${ch.id}/cut-${cutIdx}/marks.json`),
            JSON.stringify(
              makeSealedMarksForGeom({
                geom: GEOM_64,
                outDir,
                ch,
                imageRelPath: `stage-b/${ch.id}/cut-${cutIdx}/pose-1.png`,
                mode: "full",
                markedAt: markIso,
                orderIndex: markOrder++,
              }),
            ),
          );
        }
        for (const redrawIdx of [1, 2] as const) {
          writeFileSync(
            join(outDir, `stage-b/${ch.id}/redraw-${redrawIdx}/marks.json`),
            JSON.stringify(
              makeSealedMarksForGeom({
                geom: GEOM_64,
                outDir,
                ch,
                imageRelPath: `stage-b/${ch.id}/redraw-${redrawIdx}/changed.png`,
                mode: "joints-only",
                markedAt: markIso,
                orderIndex: markOrder++,
              }),
            ),
          );
        }
      }

      // 4. check-marks validates all 60 marks files
      const marksOut = await runCli(["check-marks", outDir], cliOpts);
      expect(marksOut.exitCode).toBe(0);
      expect(z.array(z.unknown()).parse(marksOut.output)).toHaveLength(60);

      // 5. joints runs all 48 Slice 10 requests via shared card controls
      const jointsOut = await runCli(["joints", outDir], cliOpts);
      expect(jointsOut.exitCode).toBe(0);
      expect(
        RunnerOutcomeSchema.parse(jointsOut.output).completed,
      ).toHaveLength(48);
      expect(servers.getLlamaRequests()).toBe(48);

      // 6. parts runs all extraction + Slice 9 jobs across bird & four-legs characters
      const parts1 = await runCli(
        ["parts", outDir, "--character", "03-pirate-parrot"],
        cliOpts,
      );
      expect(parts1.exitCode).toBe(0);
      expect(RunnerOutcomeSchema.parse(parts1.output).completed).toHaveLength(
        14,
      );

      const parts2 = await runCli(
        ["parts", outDir, "--character", "06-tabby-cat"],
        cliOpts,
      );
      expect(parts2.exitCode).toBe(0);
      expect(RunnerOutcomeSchema.parse(parts2.output).completed).toHaveLength(
        14,
      );

      // 7. Extra joint from llama-server is rejected as failed in card runner
      const extraJob = buildJointsJobs()[0]!;
      const extraDir = join(outDir, "extra-joint-test");
      const ch0 = TWELVE_CHARACTERS[0]!;
      const poseRel = `stage-b/${ch0.id}/cut-1/pose-1.png`;
      mkdirSync(dirname(join(extraDir, poseRel)), { recursive: true });
      writeFileSync(join(extraDir, poseRel), servers.pngPose);
      writeFileSync(
        join(extraDir, `stage-b/${ch0.id}/cut-1/marks.json`),
        JSON.stringify(
          makeSealedMarksForGeom({
            geom: GEOM_64,
            outDir: extraDir,
            ch: ch0,
            imageRelPath: poseRel,
            mode: "full",
            markedAt: markIso,
            orderIndex: 0,
          }),
        ),
      );
      const extraRes = await runCardJobs([extraJob], {
        outputDir: extraDir,
        comfyUrl: servers.comfyUrl,
        llamaUrl: llamaExtraUrl,
        cardStopPath,
        gpuTurnDir: join(outDir, "gpu-turn"),
      });
      expect(extraRes.failed).toHaveLength(1);
      expect(extraRes.failed[0]?.reason).toContain("Unexpected extra joints");
      expect(existsSync(join(extraDir, extraJob.outputRelPath))).toBe(false);
    } finally {
      servers.close();
      llamaExtraServer.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 60_000);
});
