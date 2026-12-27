# `@slotbench/image-host`

Shared Node client for a single trusted local ComfyUI image host, plus the shared
background-removal workflow (`BiRefNetRMBG` / `BiRefNet-general`).

## Security rules

- **Single trusted origin.** Pass the host address only to `createImageHost(endpoint)` from worker
  configuration. Never accept a URL, host, path, or endpoint from a job or user input. The origin
  must be bare `http:` or `https:` with no username, password, path, query, fragment, or backslash.
- **No redirects.** Redirect responses are refused without following on discovery, upload, prompt
  submission, history polling, picture download, and WebSocket progress.
- **Bounded replies and memory.** Every reply is checked against its byte limit before reading
  (using `Content-Length` and streaming chunk totals) and decoded with bounded native pixel limits.
  Static PNG and static WebP only; animated WebP containers are refused.
- **Untrusted host names.** Node IDs, file names, subfolders, and prompt IDs returned by the host
  are strictly validated and never used as filesystem paths or URLs.
- **Submit once.** A job submits `POST /prompt` at most once. After submission (or on upload timeout
  for a job that sets its own `timeoutMs`), any lost reply, timeout, uncorrelated history, or
  transient download error is reported as `interrupted` and never automatically retried.
- **Safe cancellation.** Aborting the `AbortSignal` stops polling, closes the progress socket, and
  throws `AbortError` without sending `/interrupt`, `/queue`, or any queue-control request.
- **Safe errors.** Thrown `ImageHostError` messages never include the host address or the submitted
  workflow graph.

## Defining a job

Call `defineImageHostJob(input)` to validate every job parameter before contacting the host:

- `prefix`: static filename prefix (`^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$`, excluding reserved device
  names). Safe in file names and regular expressions. Each run appends a fresh UUID `clientId`.
- `requirements`: required node classes (`nodes`), loader/sampler menu options (`menuChecks`), and
  on-disk model inventory checks (`modelFiles`, with optional `node` to query a folder only when
  that node exists on the host). **`host.run(job)` does not query `job.requirements`**; callers
  must call `host.checkDependencies(job.requirements)` or `host.probe(job.requirements)` before
  dispatching when preflight is needed.
- `output`: expected `SaveImage` output `node`, picture count (`number` or `{ min, max }`), `format`
  (`'png'` or static `'webp'`), pixel `size`, `maxFileBytes`, optional `maxTotalBytes`, and optional
  `dataNode` for structured non-image output (such as detection scores).
- `uploads`: optional array of PNG/WebP byte buffers with distinct safe suffixes (`_mask`, etc.).
- `graph`: `(runPrefix: string) => ImageHostGraph` builder that writes `filename_prefix: runPrefix`
  on the declared output node. ASCII-escaped graph JSON (`\uXXXX` per non-ASCII UTF-16 code unit,
  matching ComfyUI's history reply) is capped at 448 KiB so the echoed graph and `/history`
  envelope fit inside the 512 KiB JSON reply ceiling.
- `timeoutMs`: optional deadline up to 900,000 ms (default 300,000 ms).
- `samplerNode`: optional node ID for WebSocket step progress (defaults to the first `KSampler`).

### Upper limits and memory budget

| Limit                                       | Ceiling                                 |
| ------------------------------------------- | --------------------------------------- |
| Pictures per job                            | 64                                      |
| Single picture file                         | 32 MiB                                  |
| Cumulative downloaded picture bytes per job | 128 MiB                                 |
| Picture side                                | 4,096 px                                |
| Pixels per picture                          | 16,777,216 px (64 MiB RGBA)             |
| Cumulative decoded pixels per job           | 33,554,432 px (128 MiB RGBA)            |
| Uploads per job                             | 8 (32 MiB each, 64 MiB total)           |
| Submitted graph JSON (ASCII-escaped)        | 448 KiB                                 |
| Control/history JSON reply                  | 512 KiB (`LoadImage` discovery: 16 MiB) |

**Memory footprint per active job:**

- **Retained for the job:** up to **64 MiB** of input upload buffers (held on `job.uploads` for the
  whole job), plus up to **128 MiB** of compressed output picture buffers and **128 MiB** of decoded
  RGBA buffers accumulated in `result.pictures` — up to **320 MiB** retained at completion.
- **Short-lived transient overhead on top:** copying one upload into `FormData`/`Blob` while sending
  (up to **64 MiB** transient for a 32 MiB upload), joining streamed reply chunks via
  `Buffer.concat` (up to **+32 MiB** while downloading one 32 MiB picture), and decoding one picture
  in `sharp` (up to **+64 MiB** native decode buffer for a `4096×4096` picture).
- **Honest upper figure:** a single worst-case job peaking near all ceilings simultaneously can
  briefly reach roughly **420–450 MiB** of memory (320 MiB retained + up to ~96–128 MiB transient
  buffers during download/decode of the final picture).

## Background removal

`backgroundRemovalRequirements`, `backgroundRemovalNode`, `buildBackgroundRemovalGraph`,
`defineBackgroundRemovalJob`, and `removeBackground` provide the shared `BiRefNet-general` workflow
on `BiRefNetRMBG`. `removeBackground` checks `backgroundRemovalRequirements` before uploading and
refuses with `missing_dependency` if the node or any local file is absent, because a menu option
alone can trigger an unwanted model download on the host. Required host files under `models/rmbg`
(queried only when `BiRefNetRMBG` is present):

- `BiRefNet/BiRefNet-general.safetensors`
- `BiRefNet/birefnet.py`
- `BiRefNet/BiRefNet_config.py`
- `BiRefNet/config.json`

## Error handling contract

Catch `ImageHostError` and branch on `error.kind` (rethrow `AbortError` when the caller aborted):

| `error.kind`         | Meaning                                                                                                                                                                                                                      | What the caller must do                                                                                          |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `unavailable`        | Host offline, unreachable, or transient/refused pre-dispatch error (upload network failure, upload redirect, HTTP 408/429/5xx on upload, or upload timeout on a job without its own `timeoutMs`). Nothing was submitted.     | Keep the job waiting and retry later with backoff without spending job retries.                                  |
| `missing_dependency` | Required node, menu option, or local model file is absent. Nothing was submitted.                                                                                                                                            | Block the job, report missing files if any, and wait for host provisioning. Never download models automatically. |
| `failed`             | Invalid job definition, upload rejected (`4xx` or malformed reply), workflow rejected (`400`), execution error, refused download (`4xx`/redirect), oversized picture, animated WebP, or invalid format/dimensions.           | Fail the attempt cleanly; do not blindly resubmit the same invalid request.                                      |
| `interrupted`        | The job was submitted (`POST /prompt` sent) — or an upload timed out on a job that declared its own `timeoutMs` — and a timeout, lost reply, uncorrelated history, or transient download error (`408`/`429`/`5xx`) occurred. | Mark the job interrupted and **never automatically resubmit it**.                                                |
