import {describe,expect,it} from "vitest";
import JSZip from "jszip";
import {boundedOfficeArchive} from "./office-document";

describe("Office archive processing policy",()=>{
  async function office(extra?:string) {
    const zip = new JSZip();
    zip.file("[Content_Types].xml","<Types/>");
    zip.file("word/document.xml","<document/>");
    if (extra) zip.file("word/large.xml",extra);
    return zip.generateAsync({type:"arraybuffer",compression:"DEFLATE"});
  }
  it("normalizes supported archives using the existing JSZip implementation",async()=>{
    const result = await boundedOfficeArchive(await office(),"docx");
    expect(await (await JSZip.loadAsync(result)).file("word/document.xml")?.async("string")).toBe("<document/>");
  });
  it("rejects a compressed file that expands past the local bound",async()=>{
    const compressed = await office("a".repeat(9*1024*1024));
    expect(compressed.byteLength).toBeLessThan(5*1024*1024);
    await expect(boundedOfficeArchive(compressed,"docx")).rejects.toThrow("expands");
  });
  it("does not parse mislabeled archives",async()=>{
    await expect(boundedOfficeArchive(await office(),"xlsx")).rejects.toThrow("not a supported Office document");
  });
});
