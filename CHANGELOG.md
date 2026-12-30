# Changelog

## 0.2.1 - 2026-12-31

### Changed
- Set a contact email in the package author field, so n8n can send the one-time verification message when the package is submitted. No code changes.

## 0.2.0 - 2026-12-31

### Changed
- The node now follows n8n's Resource / Operation pattern: Resource **Board**, Operation **Create From Template**. This is required for n8n verification.
- **Destination Team ID** and **New Board Name** are now required. An empty value stops that item with a clear error. Before, an empty team fell back to the source board's team and an empty name to "Copy of" plus the source name.
- Optional settings moved into two collections: **Text Options** (Font, Font Size, Text Alignment) and **Sharing Options** (one entry per access setting). The **Customize Sharing** toggle and the **Text Size** selector were removed: a Sharing Option is used only when added, and the text is fitted to each frame unless a **Font Size** is added.
- The OAuth2 credential type is now `miroTemplateBoardOAuth2Api`, so it no longer clashes with n8n's built-in `miroOAuth2Api`.
- Removed the **Co-Owner** choice from **Invite Link Role**: Miro doesn't accept it when copying a board, so choosing it would have made the copy fail.
- Documented that Miro may require Support to change **Who Can Change Sharing** and **Who Can Start Collaboration Tools**, and that **Invite Link Role** is always Link Disabled on Enterprise plans.
- Each Sharing Option now starts on the default value Miro documents for that setting.
- Fixed: a board ID with a stray `%` stopped the run with a raw "URI malformed" error. It is now used as typed.
- Fixed: when Miro refused the copy because of sharing settings, the error told you to turn off "Customize Sharing", which no longer exists. It now says to change or remove the Sharing Options.
- Upgraded `@n8n/node-cli` to 1.8.1. Example workflows updated for the new layout.

Workflows saved with 0.1.0 need these settings entered again.

## 0.1.0 - 2026-12-30

### Added
- **Text Size** setting: *Fit to Frame* (default) picks the largest readable font size that fits the text inside each frame, based on that frame's size and the text length. *Fixed Size* uses one **Font Size** in every frame.
- **Font** and **Text Alignment** settings for the text placed in each frame.

### Changed
- **Renamed** the package to `n8n-nodes-template-boards-for-miro` and the node to **Template Board for Miro**. This is an unofficial node; the README, npm description and keywords now say so.
- README disclaimer now states the node is not affiliated with, endorsed, sponsored or supported by Miro or n8n.
- Replaced the node and credential icon with a neutral template-board icon.
- Text is now left-aligned in Open Sans and sized to fit its frame by default. Before, it used Miro's small default size (14) centered. Choose *Fixed Size* to control the size yourself.
