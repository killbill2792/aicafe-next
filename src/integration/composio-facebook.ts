import { z } from "zod";
import { ComposioError, type Toolkit } from "./composio";

const reads = ["FACEBOOK_GET_PAGE_POSTS", "FACEBOOK_GET_POST", "FACEBOOK_GET_COMMENTS", "FACEBOOK_GET_COMMENT",
  "FACEBOOK_GET_PAGE_INSIGHTS", "FACEBOOK_GET_POST_INSIGHTS", "FACEBOOK_GET_POST_REACTIONS"];
const id = z.string().regex(/^\d+(_\d+)*$/);
const written = z.object({ id: id.optional(), post_id: id.optional() }).transform(({ id, post_id }, context) => {
  if (!post_id && !id) { context.addIssue({ code: "custom", message: "No ID" }); return z.NEVER; }
  return (post_id ?? id)!;
});

/** A Facebook Page. The list of Pages can carry their access tokens, so only the server calls it and only for names. */
export const facebookToolkit: Toolkit = {
  slug: "facebook", name: "Facebook", reads,
  tools: [...reads, "FACEBOOK_LIST_MANAGED_PAGES", "FACEBOOK_CREATE_POST", "FACEBOOK_CREATE_MULTI_PHOTO_POST", "FACEBOOK_CREATE_COMMENT"],
  async account(run) {
    const { data } = z.object({ data: z.array(z.object({ id, name: z.string().min(1) })) }).parse(await run("FACEBOOK_LIST_MANAGED_PAGES", { user_id: "me", fields: "id,name", limit: 2 }));
    // Facebook asks its owner which Pages to share. With more than one, nobody has said which is the café's.
    if (data.length !== 1) throw new ComposioError(data.length ? "several-pages" : "no-page");
    return { id: data[0].id, label: data[0].name };
  },
  async comment(run, account, postId, commentId) {
    const post = z.object({ id: z.string(), from: z.object({ id: z.literal(account.id) }) }).safeParse(await run("FACEBOOK_GET_POST", { post_id: postId, page_id: account.id, fields: "id,from" }));
    if (!post.success) throw new ComposioError("media-owner");
    const seen = new Set<string>();
    let after: string | undefined;
    do {
      const page = z.object({ data: z.array(z.object({ id: z.string(), message: z.string().optional() })),
        paging: z.object({ next: z.string().optional(), cursors: z.object({ after: z.string().optional() }).optional() }).optional() })
        .parse(await run("FACEBOOK_GET_COMMENTS", { object_id: postId, page_id: account.id, filter: "stream", fields: "id,message", limit: 100, ...(after ? { after } : {}) }));
      const found = page.data.find(comment => comment.id === commentId);
      if (found) return found.message ?? "";
      after = page.paging?.next ? page.paging.cursors?.after : undefined;
      if (page.paging?.next && (!after || seen.has(after))) throw new ComposioError("pagination");
      if (after) seen.add(after);
    } while (after);
    return undefined;
  },
  reply: async (run, account, commentId, message) => written.parse(await run("FACEBOOK_CREATE_COMMENT", { object_id: commentId, message, page_id: account.id })),
  publish: async (run, account, { photos, text }) => written.parse(photos.length
    ? await run("FACEBOOK_CREATE_MULTI_PHOTO_POST", { page_id: account.id, photo_urls: photos, message: text })
    : await run("FACEBOOK_CREATE_POST", { page_id: account.id, message: text })),
};
