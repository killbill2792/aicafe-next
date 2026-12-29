import { z } from "zod";
import { ComposioError, type Run, type SocialAccount, type Toolkit } from "./composio";

const tools = [
  "INSTAGRAM_GET_USER_INFO", "INSTAGRAM_GET_USER_INSIGHTS", "INSTAGRAM_GET_IG_MEDIA_INSIGHTS",
  "INSTAGRAM_GET_IG_USER_MEDIA", "INSTAGRAM_GET_IG_MEDIA", "INSTAGRAM_GET_IG_MEDIA_CHILDREN",
  "INSTAGRAM_GET_IG_USER_STORIES", "INSTAGRAM_GET_IG_USER_TAGS", "INSTAGRAM_GET_IG_USER_CONTENT_PUBLISHING_LIMIT",
  "INSTAGRAM_POST_IG_USER_MEDIA", "INSTAGRAM_CREATE_CAROUSEL_CONTAINER", "INSTAGRAM_POST_IG_USER_MEDIA_PUBLISH",
  "INSTAGRAM_LIST_ALL_CONVERSATIONS", "INSTAGRAM_LIST_ALL_MESSAGES", "INSTAGRAM_GET_CONVERSATION",
  "INSTAGRAM_SEND_TEXT_MESSAGE", "INSTAGRAM_SEND_IMAGE", "INSTAGRAM_GET_IG_MEDIA_COMMENTS",
  "INSTAGRAM_GET_IG_COMMENT_REPLIES", "INSTAGRAM_POST_IG_COMMENT_REPLIES", "INSTAGRAM_POST_IG_USER_MENTIONS",
];
const id = z.string().regex(/^\d+$/);
const row = z.object({ id: z.string(), text: z.string(), username: z.string().optional(), timestamp: z.string().optional() });

async function media(run: Run, accountId: string, mediaId: string) {
  const response = await run("INSTAGRAM_GET_IG_MEDIA", { ig_media_id: mediaId, fields: "id,owner,like_count" });
  const found = z.object({ id: z.literal(mediaId), owner: z.object({ id: z.literal(accountId) }), like_count: z.int().nonnegative().optional() }).safeParse(response);
  if (!found.success) throw new ComposioError("media-owner");
  return found.data;
}

async function comments(run: Run, mediaId: string, replies = false) {
  const found = new Map<string, z.infer<typeof row>>(), seen = new Set<string>();
  let after: string | undefined;
  do {
    const page = await run(replies ? "INSTAGRAM_GET_IG_COMMENT_REPLIES" : "INSTAGRAM_GET_IG_MEDIA_COMMENTS",
      { ...(replies ? { ig_comment_id: mediaId } : { ig_media_id: mediaId }), fields: replies ? "id,text,username,timestamp" : "id,text,timestamp", ...(after ? { after } : {}) });
    for (const item of row.array().parse(page.data)) found.set(item.id, item);
    const paging = z.object({ next: z.string().optional(), cursors: z.object({ after: z.string().optional() }).optional() }).optional().parse(page.paging);
    after = paging?.next ? paging.cursors?.after : undefined;
    if (paging?.next && (!after || seen.has(after))) throw new ComposioError("pagination");
    if (after) seen.add(after);
  } while (after);
  return [...found.values()];
}

/** What came back on one of the account's posts, read when a plan is checked. */
export async function instagramEngagement(run: Run, account: SocialAccount, mediaId: string) {
  const post = await media(run, account.id, mediaId), asked = await comments(run, mediaId), durations: number[] = [];
  let answered = 0, unverifiedAnswers = 0;
  for (const comment of asked) {
    const replies = await comments(run, comment.id, true), responses = replies.filter(reply => reply.username === account.username);
    const unknownAuthor = replies.some(reply => !reply.username?.trim());
    if (!responses.length) { if (unknownAuthor) unverifiedAnswers++; continue; }
    answered++;
    // An unattributed reply could have been the account's first response.
    if (unknownAuthor) continue;
    const start = Date.parse(comment.timestamp ?? ""), first = Math.min(...responses.map(reply => Date.parse(reply.timestamp ?? "")));
    if (Number.isFinite(first) && first >= start) durations.push(first - start);
  }
  return { likes: post.like_count, comments: asked.length, answered, ...(unverifiedAnswers ? { unverifiedAnswers } : {}),
    averageMinutes: !unverifiedAnswers && answered && durations.length === answered ? Math.round(durations.reduce((a, b) => a + b, 0) / answered / 60000) : undefined };
}

export const instagramToolkit: Toolkit = {
  slug: "instagram", name: "Instagram", tools, reads: tools.filter(name => name.startsWith("INSTAGRAM_GET_") || name.startsWith("INSTAGRAM_LIST_")),
  async account(run) {
    const { id: accountId, username } = z.object({ id, username: z.string().min(1) }).parse(await run("INSTAGRAM_GET_USER_INFO", { ig_user_id: "me", fields: "id,username" }));
    return { id: accountId, username, label: "@" + username };
  },
  async comment(run, account, postId, commentId) {
    await media(run, account.id, postId);
    return (await comments(run, postId)).find(comment => comment.id === commentId)?.text;
  },
  reply: async (run, _account, commentId, message) => id.parse((await run("INSTAGRAM_POST_IG_COMMENT_REPLIES", { ig_comment_id: commentId, message })).id),
  // One photo is a post of its own; several are one post guests swipe through.
  prepare: async (run, account, { photos, text }) => id.parse((photos.length === 1
    ? await run("INSTAGRAM_POST_IG_USER_MEDIA", { ig_user_id: account.id, image_url: photos[0], caption: text })
    : await run("INSTAGRAM_CREATE_CAROUSEL_CONTAINER", { ig_user_id: account.id, child_image_urls: photos, caption: text })).id),
  publish: async (run, account, _post, prepared) => id.parse((await run("INSTAGRAM_POST_IG_USER_MEDIA_PUBLISH", { ig_user_id: account.id, creation_id: prepared })).id),
};
