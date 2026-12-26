# Scenaria HTTPS edge

There is one Scenaria instance on the shared OVHcloud VPS. Its canonical
browser origin is `https://www.scenaria.app`.

## Configuration

The locally managed Cloudflare Tunnel named `scenaria` runs as its own
[systemd service](scenaria-tunnel.service). Place the tunnel's scoped
credentials at `/etc/scenaria-edge/tunnel.json` as root with mode 0600.
Keep the account management certificate off the VPS. Set
`/etc/scenaria-edge/config.yml`, substituting the UUID from the `scenaria`
tunnel. The configuration for the shared host is shown below.

```yaml
tunnel: <scenaria tunnel UUID>
credentials-file: /run/credentials/scenaria-tunnel.service/tunnel.json
ingress:
  - hostname: www.scenaria.app
    service: http://127.0.0.1:3190
  - hostname: scenerra.com
    service: http://127.0.0.1:3190
  - service: http_status:404
```

Both hostnames lead to the dev API on loopback port 3190. Any other hostname
gets 404. The `scenerra.com` rule is retained from the earlier origin. While
Cloudflare redirects that hostname, browser traffic does not reach the rule.

The application accepts writes only from the origin in
[`SCENARIA_ORIGIN`](README.md), so the retained rule does not make the old
address a second working origin.

A read-only check of the host on 23 December 2026 found these two routes and
the 404 fallback in `/etc/scenerra-edge/config.yml`. `/etc/scenerra-dev/api.env`
held only `SCENERRA_ORIGIN=https://www.scenaria.app` and
`SCENERRA_SESSION_KEY`, and the connector's `/ready` returned 200. Read the
installed files before changing them. Removing the retained route is possible
later cleanup and needs its own authorization.

## Redirects

Cloudflare handles these before traffic reaches the tunnel. Each redirect
preserves the path and query string. HTTP 307 also preserves the method.

| Request | Result |
| --- | --- |
| `https://www.scenaria.app` | Served by the application |
| `http://www.scenaria.app` | 301 to `https://www.scenaria.app` |
| `http://` or `https://scenaria.app` | 307 to `https://www.scenaria.app` |
| `http://` or `https://scenerra.com` | 307 to `https://www.scenaria.app` |
| `http://` or `https://scenerra.app` | 307 to `https://www.scenaria.app` |
| `www.scenerra.com`, `www.scenerra.app` | Not provisioned |

These results were observed from a public client on 23 December 2026 with
`/healthz?rename=1`. The two `www` names did not resolve. The redirecting
apexes need proxied DNS records but do not need origin routes. Only
`scenerra.com` still has a retained one.

## Sessions

The session cookies `__Host-scenaria` and `__Host-scenaria-guest` belong to
the host that issued them. A session from `scenerra.com` does not carry to
`www.scenaria.app`, so members sign in again there. Saved projects stay on
the server.

## Fresh setup

1. Install the [dev runtime](README.md) with
   `SCENARIA_ORIGIN=https://www.scenaria.app` and the
   [release receiver](../release/README.md).
2. Install the tunnel credentials, the configuration and the service. A new
   installation needs only the `www.scenaria.app` rule and the 404 fallback.
3. Before adding DNS, verify the connector at
   `http://127.0.0.1:3191/ready` and compare the app's loopback
   `http://127.0.0.1:3190/healthz` to the activated SHA.
4. Confirm `www.scenaria.app` has no conflicting record, then route it to the
   tunnel. Add the redirects above.
5. Complete the recovery checks below.

## Recovery checks

Run these after setup, a restart, a rollback or an edge change.

1. The connector is ready at `http://127.0.0.1:3191/ready`.
2. Loopback and public `/healthz` both return the installed SHA.
3. TLS validates, without a certificate override, on `www.scenaria.app` and on
   each redirecting HTTPS apex: `scenaria.app`, `scenerra.com` and
   `scenerra.app`.
4. Every redirect in the table keeps the path and query, and HTTP upgrades to
   HTTPS.
5. `GET /session` without a sign-in returns a null account and a CSRF token,
   and sets the guest cookie.
6. With that cookie and token, send a sign-in with a made-up username to
   `POST /session`. With `Origin: https://www.scenaria.app` it returns 401.
   With `Origin: https://scenerra.com` it returns 403. Only the 401 attempt
   counts against the sign-in rate limit.

Use an approved test account for the signed-in checks: sign in, confirm the
initial event-stream comment arrives without waiting for an event, save a
change, then reopen the project.

## Operation

The public browser session uses Scenaria's own sign-in. Provision only
intended accounts using the server CLI. Forward API and SSE responses
without caching or buffering. Scenaria uses the Cloudflare visitor IP for
rate limiting through its loopback tunnel and ignores generic forwarded
addresses. Use the dedicated connector for this app.

If ingress fails, stop just `scenaria-tunnel.service` to take Scenaria
offline while leaving the shared connector in service. Restore ingress
only after the expected release and sign-in pass at loopback. For an
app rollback, see the [release runbook](../release/README.md#activation-and-recovery).
An app rollback leaves the tunnel, redirects and origin setting as they are.
Changing the canonical origin again requires `SCENARIA_ORIGIN`, the ingress
rules and the redirects to change together, followed by an API restart and
new sign-ins.
