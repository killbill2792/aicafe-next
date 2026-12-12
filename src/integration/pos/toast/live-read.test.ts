import {describe,expect,it,vi} from "vitest";
vi.mock("server-only",()=>({}));
import {toastReadPath} from "./live-read.server";
import {TOAST_LIVE_READ_OPERATIONS,toastReadToolName} from "./readOperations";
const restaurantId="00000000-0000-4000-8000-000000000001";
const entityId="00000000-0000-4000-8000-000000000002";
describe("native Toast live read transport",()=>{
  it("preserves provider query semantics, encodes timestamps and resolves native paths",()=>{
    expect(toastReadPath("orders/v2/ordersBulk",{restaurantId,query:{businessDate:"20261130",page:"1",pageSize:"50"}}).path)
      .toBe("/orders/v2/ordersBulk?businessDate=20261130&pageSize=50&page=1");
    expect(toastReadPath("labor/v1/timeEntries",{restaurantId,query:{startDate:"2026-11-30T00:00:00+0000"}}).path)
      .toContain("%2B0000");
    expect(toastReadPath("orders/v2/payments/{guid}",{restaurantId,entityId}).path).toBe("/orders/v2/payments/"+entityId);
    expect(toastReadPath("restaurants/v1/restaurants/{restaurantGUID}",{restaurantId}).path).toBe("/restaurants/v1/restaurants/"+restaurantId);
  });
  it("uses Toast pageToken for configuration and kitchen APIs, and fixed page only for ordersBulk",()=>{
    expect(toastReadPath("config/v2/menuItems",{restaurantId,query:{pageToken:"opaque-next"}}).path)
      .toBe("/config/v2/menuItems?pageToken=opaque-next");
    expect(toastReadPath("kitchen/v1/published/prepStations",{restaurantId,query:{pageToken:"opaque-next"}}).path)
      .toBe("/kitchen/v1/published/prepStations?pageToken=opaque-next");
    expect(toastReadPath("orders/v2/ordersBulk",{restaurantId,query:{page:"2",pageSize:"50"}}).path)
      .toBe("/orders/v2/ordersBulk?pageSize=50&page=2");
    // Pages arrive whole in a direct read: no page size over 50, and 50 when omitted.
    expect(()=>toastReadPath("orders/v2/ordersBulk",{restaurantId,query:{pageSize:"100"}})).toThrow(/at most 50/);
    expect(toastReadPath("orders/v2/ordersBulk",{restaurantId,query:{businessDate:"20261130"}}).path)
      .toBe("/orders/v2/ordersBulk?businessDate=20261130&pageSize=50");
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
