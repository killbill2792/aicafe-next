# Hosted computer presentation provenance

Assistant UI official React Elements, pinned to [51009a7c86704c6f3d75ada114f9636780402e14](https://github.com/assistant-ui/assistant-ui/tree/51009a7c86704c6f3d75ada114f9636780402e14/packages/ui/src/components/react/assistant-ui). Use the existing Computer Use, Terminal Block, File Tree, Artifact Card and Approval Card with their shared support files. The upstream components own display, not sandbox execution or permissions. The file listing has no fabricated diff statistics, and Terminal Block displays an unavailable exit code rather than guessing success.

The existing Approval Card's label and callback props handle both native website approval and secure sign-in. No permanent website permission is offered. The separate Permission Grant adaptation was deleted because the existing card covers both actions. The native OpenAI request, result, and authorization remain unchanged.
