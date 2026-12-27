# `@slotbench/image-host`

Shared Node client for a single trusted local ComfyUI image host, plus the shared
background-removal workflow (`BiRefNetRMBG` / `BiRefNet-general`).

## Security rules

- **Single trusted origin.** Pass the host address only to `createImageHost(endpoint)` from worker
  configuration. Never accept a URL, host, path, or endpoint from a job or user input. The origin
  must be bare `http:` or `https:` with no username, password, path, query, or fragment.
- **No redirects.** Redirect responses are refused without following on discovery, upload, prompt
  submission, history polling, picture download, and WebSocket progress.
- **Bounded replies and memory.** Every reply is checked against its byte limit before reading
  (using `Content-Length` and streaming chunk totals) and decoded with bounded native pixel limits.
- **Untrusted host names.** Node IDs, file names, subfolders, and prompt IDs returned by the host
  are strictly validated and never used as filesystem paths or URLs.
- **Submit once.** A job submits `POST /prompt` at most once. After submission, any lost reply,
  timeout, uncorrelated history, or transient download error is reported as `interrupted` and never
  automatically retried.
- **Safe cancellation.** Aborting the `AbortSignal` stops polling, closes the progress socket, and
  throws `AbortError` without sending `/interrupt`, `/queue`, or any queue-control request.
- **Safe errors.** Thrown `ImageHostError` messages never include the host address or the submitted
  workflow graph.

## Defining a job

Call `defineImageHostJob(input)` to validate every job parameter before contacting the host:

- `prefix`: static filename prefix (`^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$`, excluding reserved device
  names). Safe in file names and regular expressions. Each run appends a fresh UUID `clientId`.
- `requirements`: required node classes (`nodes`), loader/sampler menu options (`menuChecks`), and
  on-disk model inventory checks (`modelFiles`). Check readiness with `host.checkDependencies` or
  `host.probe` before dispatching.
- `output`: expected `SaveImage` output `node`, picture count (`number` or `{ min, max }`), `format`
  (`'png'` or `'webp'`), pixel `size`, `maxFileBytes`, optional `maxTotalBytes`, and optional
  `dataNode` for structured non-image output (such as detection scores).
- `uploads`: optional array of PNG/WebP byte buffers with distinct safe suffixes (`_mask`, etc.).
- `graph`: `(runPrefix: string) => ImageHostGraph` builder that writes `filename_prefix: runPrefix`
  on the declared output node.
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
| Control/history JSON reply                  | 512 KiB (`LoadImage` discovery: 16 MiB) |

Keeping the cumulative ceilings at 128 MiB compressed and 128 MiB decoded RGBA bounds peak memory
for one running job to at most 256 MiB (plus up to 64 MiB of upload buffers before dispatch), even
though an individual job may ask for up to 64 small frames or one large 32 MiB sheet.

## Background removal

`backgroundRemovalRequirements`, `backgroundRemovalNode`, `buildBackgroundRemovalGraph`,
`defineBackgroundRemovalJob`, and `removeBackground` provide the shared `BiRefNet-general` workflow
on `BiRefNetRMBG`. Required host files under `models/rmbg`:

- `BiRefNet/BiRefNet-general.safetensors`
- `BiRefNet/birefnet.py`
- `BiRefNet/BiRefNet_config.py`
- `BiRefNet/config.json`

## Error handling contract

Catch `ImageHostError` and branch on `error.kind` (rethrow `AbortError` when the caller aborted):

| `error.kind`         | Meaning                                                                                                                                                                                                           | What the caller must do                                                                                          |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `unavailable`        | Host offline, unreachable, or transient pre-dispatch error (e.g. HTTP 408/429/5xx on upload). Nothing was submitted.                                                                                              | Keep the job waiting and retry later with backoff.                                                               |
| `missing_dependency` | Required node, menu option, or local model file is absent. Nothing was submitted.                                                                                                                                 | Block the job, report missing files if any, and wait for host provisioning. Never download models automatically. |
| `failed`             | Invalid job definition, upload rejected (`4xx`), workflow rejected (`400`), execution error, refused download (`4xx`/redirect), oversized picture, or invalid format/dimensions.                                  | Fail the attempt cleanly; do not blindly resubmit the same invalid request.                                      |
| `interrupted`        | The job was already submitted (`POST /prompt` sent) and a timeout, lost reply, uncorrelated history, or transient download error (`408`/`429`/`5xx`) occurred. Work may still be running or finished on the host. | Mark the job interrupted and **never automatically resubmit it**.                                                |
