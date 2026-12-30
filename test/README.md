# Tests

None of this ships in the npm package (`files` only includes `dist`), and the n8n scan skips it.

| Command | What it does | Needs |
|---|---|---|
| `npm test` | Unit tests: the helper functions, the whole node run against a fake Miro (every combination of the 10 optional settings, every error path), and layout/consistency checks on the node, credentials, README, examples and `package.json`. Runs in about a second. | nothing |
| `npm run test:install` | Packs the node, installs the tarball into an empty n8n, starts that n8n and checks what it loaded. Stops only the n8n it started. | network, a few minutes |
| `npm run test:live` | Runs the node against the **real** Miro API in a test team and deletes the boards it makes. Skipped unless the three variables below are set. | a Miro token |

## The fake Miro

`test/helpers/fake-miro.mts` stands in for Miro. It follows the documented rules for copy-board (allowed
policy values, name length, `fontSize` as a string of digits), so a request real Miro would refuse is
refused here too. If Miro's rules change, change them there first.

## The live test

```sh
read -rs MIRO_TEST_TOKEN && export MIRO_TEST_TOKEN     # type the token; it is not echoed or kept in history
export MIRO_TEST_SOURCE_BOARD='https://miro.com/app/board/...'   # small template, every frame titled and unique
export MIRO_TEST_TEAM_ID='...'                                    # a team that is safe to create boards in
npm run test:live
```

- The token is read only from the environment. It is never printed or written to a file. Do not put it
  in a `.env` file, a script or the repository. Use a token for a test account or a short-lived one.
- It creates boards named "n8n-node live test ..." and deletes only those, only if they still carry that
  prefix. It never changes the template.
- `MIRO_TEST_ALL_OPTIONS=1` also tries every sharing value and prints which ones your Miro plan accepts, with Miro's own reason for each refusal. Add `MIRO_TEST_OPTION=copyAccess` (or another option name) to try just one.
  Some are expected to be refused (for example the two that need Miro Support).
- Revoke the token when you are done.
