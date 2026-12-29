import {describe,expect,it,vi} from "vitest";
vi.mock("server-only",()=>({}));
import {toastFailureText,toastReadPath} from "./live-read.server";
import {ToastApiError} from "./client";
import {TOAST_LIVE_READ_OPERATIONS,toastReadToolName} from "./readOperations";
const restaurantId="00000000-0000-4000-8000-000000000001";
const entityId="00000000-0000-4000-8000-000000000002";
describe("native Toast live read transport",()=>{
  it("preserves provider query semantics, encodes timestamps and resolves native paths",()=>{
    expect(toastReadPath("orders/v2/ordersBulk",{restaurantId,query:{businessDate:"20261130",page:"1",pageSize:"100"}}).path)
      .toBe("/orders/v2/ordersBulk?businessDate=20261130&pageSize=100&page=1");
    expect(toastReadPath("labor/v1/timeEntries",{restaurantId,query:{startDate:"2026-11-30T00:00:00+0000"}}).path)
      .toContain("%2B0000");
    expect(toastReadPath("orders/v2/payments/{guid}",{restaurantId,entityId}).path).toBe("/orders/v2/payments/"+entityId);
    expect(toastReadPath("restaurants/v1/restaurants/{restaurantGUID}",{restaurantId}).path).toBe("/restaurants/v1/restaurants/"+restaurantId);
  });
  it("never calls a fault in AI Cafe's own saved connection an answer from Toast",()=>{
    const own=toastFailureText(new ToastApiError("saved_connection_unavailable"));
    expect(own).toContain("does not mean Toast is disconnected");
    expect(own).not.toMatch(/Toast API/);
    expect(toastFailureText(new ToastApiError("unavailable",503))).toBe("Toast API unavailable (HTTP 503)");
    expect(toastFailureText(new ToastApiError("rate_limited",429,"2027-01-01T00:00:00Z"))).toBe("Toast API rate_limited (HTTP 429); retry after 2027-01-01T00:00:00Z");
  });
  it("encodes shift boundaries as UTC milliseconds without moving the interval",()=>{
    const shifts=(query:Record<string,string>)=>new URL(toastReadPath("labor/v1/shifts",{restaurantId,query}).path,"https://toast.invalid").searchParams;
    const range=shifts({startDate:"2026-12-31T23:00:00-08:00",endDate:"2027-01-01T09:00:00Z"});
    expect(range.get("startDate")).toBe("2027-01-01T07:00:00.000Z");
    expect(range.get("endDate")).toBe("2027-01-01T09:00:00.000Z");
    expect(shifts({startDate:"2027-01-01T09:00:00.231+0130"}).get("startDate")).toBe("2027-01-01T07:30:00.231Z");
    expect(shifts({shiftIds:entityId}).get("shiftIds")).toBe(entityId);
    for(const endDate of ["2027-02-29T08:00:00Z","2027-01-01T09:00:00","2027-01-01T09:00:00.0001Z"])
      expect(()=>shifts({endDate})).toThrow();
  });
  it("uses Toast pageToken for configuration and kitchen APIs, and fixed page only for ordersBulk",()=>{
    expect(toastReadPath("config/v2/menuItems",{restaurantId,query:{pageToken:"opaque-next"}}).path)
      .toBe("/config/v2/menuItems?pageToken=opaque-next");
    expect(toastReadPath("kitchen/v1/published/prepStations",{restaurantId,query:{pageToken:"opaque-next"}}).path)
      .toBe("/kitchen/v1/published/prepStations?pageToken=opaque-next");
    expect(toastReadPath("orders/v2/ordersBulk",{restaurantId,query:{page:"2",pageSize:"100"}}).path)
      .toBe("/orders/v2/ordersBulk?pageSize=100&page=2");
    expect(()=>toastReadPath("config/v2/menuItems",{restaurantId,query:{page:"1",pageSize:"100"}})).toThrow(/Unsupported Toast query parameter/);
    expect(()=>toastReadPath("orders/v2/ordersBulk",{restaurantId,query:{pageToken:"opaque-next"}})).toThrow(/Unsupported Toast query parameter/);
    expect(()=>toastReadPath("labor/v1/employees",{restaurantId,query:{pageToken:"opaque-next"}})).toThrow(/Unsupported Toast query parameter/);
  });
  it("publishes only supported location-scoped operations as unique fixed MCP tool names",()=>{
    const names=TOAST_LIVE_READ_OPERATIONS.map(operation=>toastReadToolName(operation.endpoint));
    expect(TOAST_LIVE_READ_OPERATIONS).toHaveLength(74);
    expect(new Set(names).size).toBe(names.length);
    expect(names.every(name=>/^toast_[a-z0-9_]+$/.test(name)&&name.length<=64)).toBe(true);
    expect(names).not.toContain(toastReadToolName("authentication/no_get_operations"));
    expect(names).not.toContain(toastReadToolName("era/v1/metrics/day"));
  });
  it("rejects unsupported account-wide, write, arbitrary URL and location override attempts",()=>{
    for(const operation of ["https://evil.example/x","authentication/no_get_operations","partners/v1/connectedRestaurants","era/v1/guest/payments/day","restaurants/v1/groups/{managementGroupGUID}/restaurants"])
      expect(()=>toastReadPath(operation,{restaurantId})).toThrow();
    expect(()=>toastReadPath("authentication/no_get_operations",{restaurantId})).toThrow();
    expect(()=>toastReadPath("orders/v2/ordersBulk",{restaurantId,query:{restaurantGuid:entityId}})).toThrow();
    expect(()=>toastReadPath("orders/v2/ordersBulk",{restaurantId,query:{pageSize:"1000"}})).toThrow();
    expect(()=>toastReadPath("orders/v2/orders/{guid}",{restaurantId,entityId:"../authentication"})).toThrow();
  });
});
