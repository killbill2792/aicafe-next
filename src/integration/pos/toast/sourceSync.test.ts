import {describe,expect,it,vi} from "vitest";
vi.mock("server-only",()=>({}));
import {sourceBusinessDay} from "./sourceDates";
import {nextOrderWindow} from "./sourceSync.server";
describe("existing source checkpoint and closeout semantics",()=>{
 it("retains local closeout before the new business day, including DST",()=>{
  expect(sourceBusinessDay(new Date("2026-12-01T10:30:00Z"),"America/Los_Angeles",4)).toBe("2026-11-30");
  expect(sourceBusinessDay(new Date("2026-12-01T12:30:00Z"),"America/Los_Angeles",4)).toBe("2026-12-01");
  expect(sourceBusinessDay(new Date("2026-07-01T10:30:00Z"),"America/Los_Angeles",4)).toBe("2026-06-30");
 });
 it("uses the last proven watermark, with replay overlap and one-hour recovery",()=>{
  expect(nextOrderWindow("2026-12-01T11:00:00Z",new Date("2026-12-01T15:00:00Z"))).toEqual({
   modifiedFrom:"2026-12-01T10:58:00.000Z",modifiedThrough:"2026-12-01T12:00:00.000Z"});
  expect(nextOrderWindow("2026-12-01T14:58:00Z",new Date("2026-12-01T15:00:00Z"))).toBeNull();
 });
});
