"use client";

// Assistant UI registry source: d74944a521694360c1e7109959be33283cf1ccab; relative imports adapt the existing presentation block.

import { useEffect, useState } from "react";
import { useAuiState } from "@assistant-ui/react";

const useFileSrc = (file: File | undefined) => {
  const [entry, setEntry] = useState<{ file: File; url: string } | undefined>(
    undefined,
  );

  useEffect(() => {
    // The object URL is a browser resource whose lifetime has to straddle
    // commit, so allocation, revocation, and clearing the entry that names a
    // revoked URL all belong to the effect.
    if (!file) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setEntry(undefined);
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    setEntry({ file, url: objectUrl });

    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [file]);

  return entry !== undefined && entry.file === file ? entry.url : undefined;
};

export const useAttachmentSrc = () => {
  // Native primitive selectors avoid an additional Zustand dependency.
  const file = useAuiState(s => s.attachment.type === "image" ? s.attachment.file : undefined);
  const src = useAuiState(s => s.attachment.type === "image" && !s.attachment.file
    ? s.attachment.content?.find(c => c.type === "image")?.image : undefined);
  return useFileSrc(file) ?? src;
};
