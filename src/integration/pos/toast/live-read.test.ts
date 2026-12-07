import {describe,expect,it,vi} from "vitest";
vi.mock("server-only",()=>({}));
import {toastReadPath} from "./live-read.server";
const restaurantId="00000000-0000-4000-8000-000000000001";
const entityId="00000000-0000-4000-8000-000000000002";
describe("native Toast live read transport",()=>{
  it("preserves provider query semantics, encodes timestamps and resolves native paths",()=>{
    expect(toastReadPath({restaurantId,operation:"orders/v2/ordersBulk",query:{businessDate:"20261130",page:"1",pageSize:"100"}}).path)
      .toBe("/orders/v2/ordersBulk?businessDate=20261130&page=1&pageSize=100");
    expect(toastReadPath({restaurantId,operation:"labor/v1/timeEntries",query:{startDate:"2026-11-30T00:00:00+0000"}}).path)
      .toContain("%2B0000");
    expect(toastReadPath({restaurantId,operation:"orders/v2/payments/{guid}",entityId}).path).toBe("/orders/v2/payments/"+entityId);
    expect(toastReadPath({restaurantId,operation:"restaurants/v1/restaurants/{restaurantGUID}"}).path).toBe("/restaurants/v1/restaurants/"+restaurantId);
  });
  it("uses Toast pageToken for configuration and kitchen APIs, and fixed page only for ordersBulk",()=>{
    expect(toastReadPath({restaurantId,operation:"config/v2/menuItems",query:{pageToken:"opaque-next"}}).path)
      .toBe("/config/v2/menuItems?pageToken=opaque-next");
    expect(toastReadPath({restaurantId,operation:"kitchen/v1/published/prepStations",query:{pageToken:"opaque-next"}}).path)
      .toBe("/kitchen/v1/published/prepStations?pageToken=opaque-next");
    expect(toastReadPath({restaurantId,operation:"orders/v2/ordersBulk",query:{page:"2",pageSize:"100"}}).path)
      .toBe("/orders/v2/ordersBulk?page=2&pageSize=100");
    expect(()=>toastReadPath({restaurantId,operation:"config/v2/menuItems",query:{page:"1",pageSize:"100"}})).toThrow(/pageToken/);
    expect(()=>toastReadPath({restaurantId,operation:"orders/v2/ordersBulk",query:{pageToken:"opaque-next"}})).toThrow(/pageToken/);
    expect(()=>toastReadPath({restaurantId,operation:"labor/v1/employees",query:{pageToken:"opaque-next"}})).toThrow(/pageToken/);
  });
  it("rejects unsupported account-wide, write, arbitrary URL and location override attempts",()=>{
    for(const operation of ["https://evil.example/x","authentication/no_get_operations","partners/v1/connectedRestaurants","era/v1/guest/payments/day","restaurants/v1/groups/{managementGroupGUID}/restaurants"])
      expect(()=>toastReadPath({restaurantId,operation})).toThrow();
    expect(()=>toastReadPath({restaurantId,operation:"orders/v2/ordersBulk",query:{restaurantGuid:entityId}})).toThrow();
    expect(()=>toastReadPath({restaurantId,operation:"orders/v2/ordersBulk",query:{pageSize:"1000"}})).toThrow();
    expect(()=>toastReadPath({restaurantId,operation:"orders/v2/orders/{guid}",entityId:"../authentication"})).toThrow();
  });
});
