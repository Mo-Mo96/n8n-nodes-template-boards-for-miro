# n8n-nodes-template-boards-for-miro

An unofficial [n8n](https://n8n.io) community node that copies a Miro board as a template and fills its frames with data from your workflow.

Design a board once, with frames like **Call Summary**, **Pain Points**, and **Next Steps**. Every time your workflow runs, the node makes a fresh copy of that board and puts your data into the matching frames. The template itself is never changed.

> **Unofficial community node.** It is not affiliated with, endorsed, sponsored or supported by Miro or n8n. "Miro" is a trademark of its owner and is used here only to say which service this node works with.

## How it works

1. You pick a **template board**. The node reads its frames and shows one field per frame title in the n8n editor.
2. You map workflow data into those fields (for example, a form answer or a spreadsheet column).
3. When the workflow runs, the node copies the whole board (layout, colours, shapes and all), finds each frame on the copy by its **title**, and adds your text inside it.
4. It outputs the new board's link, so later steps can send it to Slack, email, a CRM, and so on.

Each input item creates one board. A spreadsheet with 10 rows makes 10 boards.

## Installation

In n8n, go to **Settings → Community Nodes → Install** and enter:

```
n8n-nodes-template-boards-for-miro
```

See n8n's guide to [installing community nodes](https://docs.n8n.io/integrations/community-nodes/installation/) for details.

> **Not a verified node (yet).** This node has not been verified by n8n, so it can't be installed on n8n Cloud. On self-hosted n8n it installs as usual. If your instance blocks unverified packages, set `N8N_UNVERIFIED_PACKAGES_ENABLED=true`.

## Connecting to Miro

The node supports two ways to sign in. Both need a Miro app with these scopes:

- `boards:read`
- `boards:write`

### Step 1: Create a Miro app

1. In Miro, click your profile picture (top right), choose **Profile**, open **Your apps**, then click **Create new app**.
2. Give it a name (for example, "n8n") and choose the team it belongs to.
3. Under **Permissions**, select `boards:read` and `boards:write`.
4. Keep this page open. You'll need the **Client ID** and **Client secret** for OAuth2.

### Option A: Access token (quickest)

1. On your Miro app page, click **Install app and get OAuth token** and pick a team.
2. Copy the token.
3. In n8n, open the node, set **Authentication** to **Access Token**, and create a **Miro API** credential with that token.

### Option B: OAuth2 (recommended)

1. In n8n, open the node, set **Authentication** to **OAuth2**, and create a **Miro OAuth2 API** credential.
2. Copy the **OAuth Redirect URL** shown in n8n (it ends in `/rest/oauth2-credential/callback`).
3. On your Miro app page, add that URL under **Redirect URI for OAuth2.0** and save.
4. Back in n8n, paste your app's **Client ID** and **Client secret**, then click **Connect my account** and approve access in Miro.

If your Miro app uses expiring tokens, n8n refreshes them automatically.

## Preparing your template board

The node matches frames by **title**, so:

- Every frame you want to fill needs a **title**.
- Every title must be **unique** on the board.

If a frame is untitled or two frames share a title, the editor shows the problem in place of the fields, and runs stop before anything is copied.

Changed the template in Miro? When n8n notices the frame list is out of date, it shows a ⚠ next to **Frame Content**. Click ↻ to reload.

## Settings

The node has one resource, **Board**, with one operation, **Create From Template**.

| Setting | What it does |
|---|---|
| **Authentication** | Access Token or OAuth2. |
| **Source Board** | Link to (or ID of) the template board. It is never changed. |
| **Destination Team ID** | Required. The numeric ID of the Miro team where new boards are created. Open the team in Miro: the ID is the number after `/team/` in the address bar, e.g. `https://miro.com/app/dashboard/org/1234567890/team/3458764685449601227/`. |
| **New Board Name** | Required. Name for each new board (max 60 characters). Supports expressions, e.g. `Call with {{ $json.customer }}`. |
| **Frame Content** | One field per frame. Every frame must get content. |

Optional settings are added with the **Add Text Option** and **Add Sharing Option** buttons:

| Option | What it does |
|---|---|
| **Font Size** (Text Options) | Use one font size in every frame. Without it, the largest size that fits the text is picked for each frame, so larger frames get larger text. |
| **Font** / **Text Alignment** (Text Options) | Font and alignment of the text placed in each frame. Defaults: Open Sans, left. |
| **Sharing Options** | Set link access, team and organization access, and who can share, copy, or start collaboration tools. Settings you don't add follow your Miro defaults. |

Some sharing options may be restricted by your Miro plan or organization. If Miro refuses a setting, the node stops and nothing is created.

Two settings, **Who Can Change Sharing** and **Who Can Start Collaboration Tools**, can only be changed with help from Miro Support, so Miro may refuse them. **Invite Link Role** is always *Link Disabled* on Enterprise plans, whatever you choose.

## Output

Each new board returns:

| Field | Description |
|---|---|
| `boardId` | ID of the new board |
| `boardUrl` | Link to open the new board |
| `boardName` | Name of the new board |
| `teamId` | Team the board was created in |
| `sourceBoardId` | ID of the template board |
| `appliedPolicy` | Sharing settings sent to Miro, or `Miro defaults` |
| `populatedFrames` | Each filled frame's title, frame ID, and text ID |

## Safety checks

- **Before copying**, the node re-checks the template (titles still unique, mapped frames still exist) and that every frame has content. If anything fails, nothing is created.
- **After copying**, if filling a frame fails, the error includes the new board's link and which frames were already filled, so nothing is lost silently.
- With **Continue on Fail** turned on, one failing item doesn't stop the others.

## Example workflow

**n8n Form → Template Board for Miro → Slack**

1. A form collects Customer, Call Summary, Pain Points, and Next Steps.
2. Template Board for Miro copies your call template and fills each frame.
3. Slack posts the new board's link to your team channel.

Ready-made workflows you can import into n8n (**⋯ → Import from file**) are in the [`examples`](examples) folder:

- [`customer-call-recap.workflow.json`](examples/customer-call-recap.workflow.json)
- [`customer-call-recap-bullets.workflow.json`](examples/customer-call-recap-bullets.workflow.json): same flow, with each answer turned into bullet points.

## Compatibility

Tested with n8n 2.41.4, 2.41.6, 2.50.8 and 2.50.21.

## Resources

- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)
- [Miro REST API](https://developers.miro.com/reference)
- [Miro OAuth 2.0 guide](https://developers.miro.com/docs/getting-started-with-oauth)

## Support

This is a personal, open-source project provided as-is, with no warranty or guaranteed support. Questions and bug reports are welcome as [GitHub issues](https://github.com/Mo-Mo96/n8n-nodes-template-boards-for-miro/issues). For problems with Miro itself, contact Miro; they don't support this node.

## License

[MIT](LICENSE.md)