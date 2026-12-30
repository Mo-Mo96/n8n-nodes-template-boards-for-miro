# Changelog

## 0.1.0 - 2026-12-30

### Added
- **Text Size** setting: *Fit to Frame* (default) picks the largest readable font size that fits the text inside each frame, based on that frame's size and the text length. *Fixed Size* uses one **Font Size** in every frame.
- **Font** and **Text Alignment** settings for the text placed in each frame.

### Changed
- **Renamed** the package to `n8n-nodes-template-boards-for-miro` and the node to **Template Board for Miro**. This is an unofficial node; the README, npm description and keywords now say so.
- README disclaimer now states the node is not affiliated with, endorsed, sponsored or supported by Miro or n8n.
- Replaced the node and credential icon with a neutral template-board icon.
- Text is now left-aligned in Open Sans and sized to fit its frame by default. Before, it used Miro's small default size (14) centered. Choose *Fixed Size* to control the size yourself.
