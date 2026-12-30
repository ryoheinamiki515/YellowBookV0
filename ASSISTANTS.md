# Using YellowBook from AI assistants

The API includes an [MCP](https://modelcontextprotocol.io) server, so Claude, ChatGPT and other assistants
can look up, add, edit and delete people and plans. Each person connects their own assistant and signs in
with their own Firebase email and password. The assistant sees only what that person sees in the app.

**Server URL:** `https://yellowbookv0-production.up.railway.app/mcp`

## Turning it on

It stays off (404) until these are set on the API server:

| Variable | Value |
|---|---|
| `YB_FIREBASE_PROJECT_ID`, `YB_FIREBASE_LINKS` | See [FIREBASE_TRANSITION.md](FIREBASE_TRANSITION.md). Only linked people can sign in. |
| `YB_FIREBASE_KEYLESS` | `1`, unless the server has Google credentials. |
| `YB_FIREBASE_WEB_API_KEY` | Firebase console → Project settings → General → Web API key. A public identifier, not a secret. If the key is restricted, it must allow the Identity Toolkit API and this site. |
| `APP_BASE_URL` | The API's public HTTPS origin, if it isn't the one above. |

Deploying runs a migration that only adds tables. To turn assistants off, unset `YB_FIREBASE_WEB_API_KEY`.

## Connecting

Add a custom connector (or custom MCP server) with the URL above. If asked, choose **OAuth** with
**automatic / dynamic client registration** and leave the client ID and secret empty. A YellowBook page opens
to sign in and approve.

- **Claude:** Settings → Connectors → Add custom connector.
- **ChatGPT:** chatgpt.com/plugins → + → Add custom MCP server. OpenAI limits this to some plans.
- **Others:** anything that supports remote MCP servers (Streamable HTTP) with OAuth.

To disconnect one, open `/connected-assistants` on the API's address.

## How it works

- `api/src/assistants/tools.ts` defines the tools. They call the same `services/people.ts` and
  `services/plans.ts` functions as the app's API, so the rules are the same. Sharing, invites, messages and
  account deletion are deliberately not available.
- `api/src/assistants/oauthProvider.ts` stores OAuth clients, codes and tokens; the MCP SDK handles the protocol.
  Tokens work only at `/mcp`, not on `/v1`. Only hashes are stored. Access tokens last an hour and refresh
  tokens 90 days from last use.
- The password goes from the browser straight to Firebase. The API checks the resulting ID token against
  `YB_FIREBASE_LINKS`, and checks the link again on every assistant request. Removing a link cuts off that
  person's assistants after a restart. Disabling the Firebase user or changing its password does not:
  disconnect the assistant too.

## Testing

```bash
cd api
# Needs a disposable, migrated Postgres. Without the variable, the end-to-end tests are skipped.
ASSISTANT_TEST_DATABASE_URL=postgresql://app:app@localhost:5432/events npm test
```

With `DEV_AUTH=1` the server is on without Firebase, and the sign-in page asks for a dev user name instead.
To try the tools by hand: `npx @modelcontextprotocol/inspector`, then `http://localhost:3000/mcp`.
