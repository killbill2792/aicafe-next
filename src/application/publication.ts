import { z } from "zod";

const identifier=z.string().regex(/^\d+$/);
export const publication=z.object({
  accountId:identifier,
  validFrom:z.iso.datetime({offset:true}),expiresAt:z.iso.datetime({offset:true}),
  decision:z.object({id:z.uuid().toLowerCase(),revision:z.number().int().positive()}).strict().optional(),
  content:z.discriminatedUnion("type",[
    z.object({type:z.literal("image"),imageId:z.uuid(),caption:z.string().trim().min(1)}).strict(),
    z.object({type:z.literal("reply"),mediaId:identifier,commentId:identifier,message:z.string().trim().min(1)}).strict(),
  ]),
}).strict();
export type Publication=z.infer<typeof publication>;

export function publicationFunctions(metadata:Record<string,string>) {
  if(metadata.kind!=="work" && metadata.kind!=="conversation")return [];
  return [{type:"function" as const,name:"request_instagram",description:"Instagram publication approval",async:true,defer_loading:true,parameters:z.toJSONSchema(publication)}];
}

export function assertWindow(draft:Publication,now=Date.now()) {
  return Date.parse(draft.validFrom)<=now && now<Date.parse(draft.expiresAt);
}
