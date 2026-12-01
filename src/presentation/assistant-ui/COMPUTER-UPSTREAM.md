# Hosted computer presentation provenance

Assistant UI official React Elements, pinned to [51009a7c86704c6f3d75ada114f9636780402e14](https://github.com/assistant-ui/assistant-ui/tree/51009a7c86704c6f3d75ada114f9636780402e14/packages/ui/src/components/react/assistant-ui). Imported Computer Use, Terminal Block, File Tree, Artifact Card, Permission Grant, Approval Card and their shared support files. Existing AI Cafe theme and registry utilities are retained. Only import paths and two capability-specific props differ: workspace file listing has no fabricated diff statistics, and permission grants can omit permanent approval because OpenAI's origin request is not an always-allow grant. The upstream components own their display, not sandbox execution or permissions.

Terminal Block additionally displays an unavailable exit code rather than guessing success, and Permission Grant labels the native origin approval without implying indefinite access.
