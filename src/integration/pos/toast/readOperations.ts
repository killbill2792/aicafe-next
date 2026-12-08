// Provider operation metadata shared by connector discovery and the diagnostic probe.
type Scope="date"|"window"|"none"|"restaurant"|"id"|"unsupported"|"era_request";
export type ToastReadOperation={endpoint:string;path:string;doc:string;scope:Scope;page?:boolean;source?:string};
/** Explicit inventory; each operation is attempted or recorded as a prerequisite/method gap. */
/** 88 GET operations, nine ERA requests, five no-GET family rows (Toast specs). */
export const TOAST_READ_ENDPOINTS:readonly ToastReadOperation[] = [
  {"endpoint": "authentication/no_get_operations", "path": "/", "doc": "https://doc.toasttab.com/openapi/authentication/overview/", "scope": "unsupported"},
  {"endpoint": "creditcards/no_get_operations", "path": "/", "doc": "https://doc.toasttab.com/openapi/creditcards/overview/", "scope": "unsupported"},
  {"endpoint": "giftcards/no_get_operations", "path": "/", "doc": "https://doc.toasttab.com/openapi/giftcards/overview/", "scope": "unsupported"},
  {"endpoint": "loyalty/no_get_operations", "path": "/", "doc": "https://doc.toasttab.com/openapi/loyalty/overview/", "scope": "unsupported"},
  {"endpoint": "tender/no_get_operations", "path": "/", "doc": "https://doc.toasttab.com/openapi/tender/overview/", "scope": "unsupported"},
  {"endpoint": "orders/v2/ordersBulk", "path": "/orders/v2/ordersBulk", "doc": "https://doc.toasttab.com/openapi/orders/operation/ordersBulkGet/", "scope": "date", "page": true},
  {"endpoint": "orders/v2/payments", "path": "/orders/v2/payments", "doc": "https://doc.toasttab.com/openapi/orders/operation/paymentsGet/", "scope": "date"},
  {"endpoint": "orders/v2/orders", "path": "/orders/v2/orders", "doc": "https://doc.toasttab.com/openapi/orders/operation/ordersGet/", "scope": "date"},
  {"endpoint": "menus/v2/menus", "path": "/menus/v2/menus", "doc": "https://doc.toasttab.com/openapi/menus/operation/menusGet/", "scope": "none"},
  {"endpoint": "menus/v2/metadata", "path": "/menus/v2/metadata", "doc": "https://doc.toasttab.com/openapi/menus/operation/metadataGet/", "scope": "none"},
  {"endpoint": "menus/v3/menus", "path": "/menus/v3/menus", "doc": "https://doc.toasttab.com/openapi/menusv3/operation/menusGet/", "scope": "none"},
  {"endpoint": "menus/v3/metadata", "path": "/menus/v3/metadata", "doc": "https://doc.toasttab.com/openapi/menusv3/operation/metadataGet/", "scope": "none"},
  {"endpoint": "config/v2/alternatePaymentTypes", "path": "/config/v2/alternatePaymentTypes", "doc": "https://doc.toasttab.com/openapi/configuration/operation/alternatePaymentTypesGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/breakTypes", "path": "/config/v2/breakTypes", "doc": "https://doc.toasttab.com/openapi/configuration/operation/breakTypesGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/cashDrawers", "path": "/config/v2/cashDrawers", "doc": "https://doc.toasttab.com/openapi/configuration/operation/cashDrawersGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/diningOptions", "path": "/config/v2/diningOptions", "doc": "https://doc.toasttab.com/openapi/configuration/operation/diningOptionsGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/discounts", "path": "/config/v2/discounts", "doc": "https://doc.toasttab.com/openapi/configuration/operation/discountsGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/menuGroups", "path": "/config/v2/menuGroups", "doc": "https://doc.toasttab.com/openapi/configuration/operation/menuGroupsGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/menuItems", "path": "/config/v2/menuItems", "doc": "https://doc.toasttab.com/openapi/configuration/operation/menuItemsGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/menuOptionGroups", "path": "/config/v2/menuOptionGroups", "doc": "https://doc.toasttab.com/openapi/configuration/operation/menuOptionGroupsGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/menus", "path": "/config/v2/menus", "doc": "https://doc.toasttab.com/openapi/configuration/operation/menusGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/noSaleReasons", "path": "/config/v2/noSaleReasons", "doc": "https://doc.toasttab.com/openapi/configuration/operation/noSaleReasonsGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/payoutReasons", "path": "/config/v2/payoutReasons", "doc": "https://doc.toasttab.com/openapi/configuration/operation/payoutReasonsGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/preModifierGroups", "path": "/config/v2/preModifierGroups", "doc": "https://doc.toasttab.com/openapi/configuration/operation/preModifierGroupsGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/preModifiers", "path": "/config/v2/preModifiers", "doc": "https://doc.toasttab.com/openapi/configuration/operation/preModifiersGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/priceGroups", "path": "/config/v2/priceGroups", "doc": "https://doc.toasttab.com/openapi/configuration/operation/priceGroupsGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/printers", "path": "/config/v2/printers", "doc": "https://doc.toasttab.com/openapi/configuration/operation/printersGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/restaurantServices", "path": "/config/v2/restaurantServices", "doc": "https://doc.toasttab.com/openapi/configuration/operation/restaurantServicesGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/revenueCenters", "path": "/config/v2/revenueCenters", "doc": "https://doc.toasttab.com/openapi/configuration/operation/revenueCentersGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/salesCategories", "path": "/config/v2/salesCategories", "doc": "https://doc.toasttab.com/openapi/configuration/operation/salesCategoriesGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/serviceAreas", "path": "/config/v2/serviceAreas", "doc": "https://doc.toasttab.com/openapi/configuration/operation/serviceAreasGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/serviceCharges", "path": "/config/v2/serviceCharges", "doc": "https://doc.toasttab.com/openapi/configuration/operation/serviceChargesGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/tables", "path": "/config/v2/tables", "doc": "https://doc.toasttab.com/openapi/configuration/operation/tablesGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/taxRates", "path": "/config/v2/taxRates", "doc": "https://doc.toasttab.com/openapi/configuration/operation/taxRatesGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/tipWithholding", "path": "/config/v2/tipWithholding", "doc": "https://doc.toasttab.com/openapi/configuration/operation/tipWithholdingGet/", "scope": "none", "page": true},
  {"endpoint": "config/v2/voidReasons", "path": "/config/v2/voidReasons", "doc": "https://doc.toasttab.com/openapi/configuration/operation/voidReasonsGet/", "scope": "none", "page": true},
  {"endpoint": "labor/v1/employees", "path": "/labor/v1/employees", "doc": "https://doc.toasttab.com/openapi/labor/operation/employeesGet/", "scope": "none"},
  {"endpoint": "labor/v1/jobs", "path": "/labor/v1/jobs", "doc": "https://doc.toasttab.com/openapi/labor/operation/jobsGet/", "scope": "none"},
  {"endpoint": "labor/v1/shifts", "path": "/labor/v1/shifts", "doc": "https://doc.toasttab.com/openapi/labor/operation/shiftsGet/", "scope": "window"},
  {"endpoint": "labor/v1/timeEntries", "path": "/labor/v1/timeEntries", "doc": "https://doc.toasttab.com/openapi/labor/operation/timeEntriesGet/", "scope": "window"},
  {"endpoint": "cashmgmt/v1/deposits", "path": "/cashmgmt/v1/deposits", "doc": "https://doc.toasttab.com/openapi/cashmanagement/operation/depositsGet/", "scope": "date"},
  {"endpoint": "cashmgmt/v1/entries", "path": "/cashmgmt/v1/entries", "doc": "https://doc.toasttab.com/openapi/cashmanagement/operation/entriesGet/", "scope": "date"},
  {"endpoint": "stock/v1/inventory", "path": "/stock/v1/inventory", "doc": "https://doc.toasttab.com/openapi/stock/operation/getInventory/", "scope": "none"},
  {"endpoint": "kitchen/v1/export/itemFulfillments", "path": "/kitchen/v1/export/itemFulfillments", "doc": "https://doc.toasttab.com/openapi/kitchen/operation/itemFulfillmentsGet/", "scope": "date"},
  {"endpoint": "kitchen/v1/published/prepStations", "path": "/kitchen/v1/published/prepStations", "doc": "https://doc.toasttab.com/openapi/kitchen/operation/prepStationsGet/", "scope": "none", "page": true},
  {"endpoint": "partners/v1/connectedRestaurants", "path": "/partners/v1/connectedRestaurants", "doc": "https://doc.toasttab.com/openapi/partners/operation/connectedRestaurantsGet/", "scope": "none", "page": true},
  {"endpoint": "partners/v1/restaurants", "path": "/partners/v1/restaurants", "doc": "https://doc.toasttab.com/openapi/partners/operation/restaurantsGet/", "scope": "none"},
  {"endpoint": "packaging/v1/published/packagingConfig", "path": "/packaging/v1/published/packagingConfig", "doc": "https://doc.toasttab.com/openapi/packaging/operation/getPackagingConfig/", "scope": "none"},
  {"endpoint": "restaurant-availability/v1/availability", "path": "/restaurant-availability/v1/availability", "doc": "https://doc.toasttab.com/openapi/rx.availability.service/operation/availabilityGet/", "scope": "none"},
  {"endpoint": "ordermgmt-config/v1/published/orderingSchedule", "path": "/ordermgmt-config/v1/published/orderingSchedule", "doc": "https://doc.toasttab.com/openapi/ordermgmt.configuration/operation/orderingScheduleGet/", "scope": "none"},
  {"endpoint": "device-details/v1/device-info", "path": "/device-details/v1/device-info", "doc": "https://doc.toasttab.com/openapi/devicedetails/operation/getDeviceInfo/", "scope": "none"},
  {"endpoint": "restaurants/v1/restaurants/{restaurantGUID}", "path": "/restaurants/v1/restaurants/{restaurantGUID}", "doc": "https://doc.toasttab.com/openapi/restaurants/operation/restaurantsRestaurantGuidGet/", "scope": "restaurant"},
  {"endpoint": "orders/v2/payments/{guid}", "path": "/orders/v2/payments/{guid}", "doc": "https://doc.toasttab.com/openapi/orders/operation/paymentsGuidGet/", "scope": "id", "source": "orders/v2/payments"},
  {"endpoint": "orders/v2/orders/{guid}", "path": "/orders/v2/orders/{guid}", "doc": "https://doc.toasttab.com/openapi/orders/operation/ordersGuidGet/", "scope": "id", "source": "orders/v2/ordersBulk"},
  {"endpoint": "config/v2/alternatePaymentTypes/{guid}", "path": "/config/v2/alternatePaymentTypes/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/alternatePaymentTypesGuidGet/", "scope": "id", "source": "config/v2/alternatePaymentTypes"},
  {"endpoint": "config/v2/breakTypes/{guid}", "path": "/config/v2/breakTypes/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/breakTypesGuidGet/", "scope": "id", "source": "config/v2/breakTypes"},
  {"endpoint": "config/v2/cashDrawers/{guid}", "path": "/config/v2/cashDrawers/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/cashDrawersGuidGet/", "scope": "id", "source": "config/v2/cashDrawers"},
  {"endpoint": "config/v2/diningOptions/{guid}", "path": "/config/v2/diningOptions/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/diningOptionsGuidGet/", "scope": "id", "source": "config/v2/diningOptions"},
  {"endpoint": "config/v2/discounts/{guid}", "path": "/config/v2/discounts/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/discountsGuidGet/", "scope": "id", "source": "config/v2/discounts"},
  {"endpoint": "config/v2/menuGroups/{guid}", "path": "/config/v2/menuGroups/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/menuGroupsGuidGet/", "scope": "id", "source": "config/v2/menuGroups"},
  {"endpoint": "config/v2/menuItems/{guid}", "path": "/config/v2/menuItems/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/menuItemsGuidGet/", "scope": "id", "source": "config/v2/menuItems"},
  {"endpoint": "config/v2/menuOptionGroups/{guid}", "path": "/config/v2/menuOptionGroups/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/menuOptionGroupsGuidGet/", "scope": "id", "source": "config/v2/menuOptionGroups"},
  {"endpoint": "config/v2/menus/{guid}", "path": "/config/v2/menus/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/menusGuidGet/", "scope": "id", "source": "config/v2/menus"},
  {"endpoint": "config/v2/noSaleReasons/{guid}", "path": "/config/v2/noSaleReasons/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/noSaleReasonsGuidGet/", "scope": "id", "source": "config/v2/noSaleReasons"},
  {"endpoint": "config/v2/payoutReasons/{guid}", "path": "/config/v2/payoutReasons/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/payoutReasonsGuidGet/", "scope": "id", "source": "config/v2/payoutReasons"},
  {"endpoint": "config/v2/preModifierGroups/{guid}", "path": "/config/v2/preModifierGroups/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/preModifierGroupsGuidGet/", "scope": "id", "source": "config/v2/preModifierGroups"},
  {"endpoint": "config/v2/preModifiers/{guid}", "path": "/config/v2/preModifiers/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/preModifiersGuidGet/", "scope": "id", "source": "config/v2/preModifiers"},
  {"endpoint": "config/v2/priceGroups/{guid}", "path": "/config/v2/priceGroups/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/priceGroupsGuidGet/", "scope": "id", "source": "config/v2/priceGroups"},
  {"endpoint": "config/v2/printers/{guid}", "path": "/config/v2/printers/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/printersGuidGet/", "scope": "id", "source": "config/v2/printers"},
  {"endpoint": "config/v2/restaurantServices/{guid}", "path": "/config/v2/restaurantServices/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/restaurantServicesGuidGet/", "scope": "id", "source": "config/v2/restaurantServices"},
  {"endpoint": "config/v2/revenueCenters/{guid}", "path": "/config/v2/revenueCenters/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/revenueCentersGuidGet/", "scope": "id", "source": "config/v2/revenueCenters"},
  {"endpoint": "config/v2/salesCategories/{guid}", "path": "/config/v2/salesCategories/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/salesCategoriesGuidGet/", "scope": "id", "source": "config/v2/salesCategories"},
  {"endpoint": "config/v2/serviceAreas/{guid}", "path": "/config/v2/serviceAreas/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/serviceAreasGuidGet/", "scope": "id", "source": "config/v2/serviceAreas"},
  {"endpoint": "config/v2/serviceCharges/{guid}", "path": "/config/v2/serviceCharges/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/serviceChargesGuidGet/", "scope": "id", "source": "config/v2/serviceCharges"},
  {"endpoint": "config/v2/tables/{guid}", "path": "/config/v2/tables/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/tablesGuidGet/", "scope": "id", "source": "config/v2/tables"},
  {"endpoint": "config/v2/taxRates/{guid}", "path": "/config/v2/taxRates/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/taxRatesGuidGet/", "scope": "id", "source": "config/v2/taxRates"},
  {"endpoint": "config/v2/voidReasons/{guid}", "path": "/config/v2/voidReasons/{guid}", "doc": "https://doc.toasttab.com/openapi/configuration/operation/voidReasonsGuidGet/", "scope": "id", "source": "config/v2/voidReasons"},
  {"endpoint": "labor/v1/employees/{employeeId}", "path": "/labor/v1/employees/{employeeId}", "doc": "https://doc.toasttab.com/openapi/labor/operation/employeesEmployeeIdGet/", "scope": "id", "source": "labor/v1/employees"},
  {"endpoint": "labor/v1/jobs/{jobId}", "path": "/labor/v1/jobs/{jobId}", "doc": "https://doc.toasttab.com/openapi/labor/operation/jobsJobIdGet/", "scope": "id", "source": "labor/v1/jobs"},
  {"endpoint": "labor/v1/shifts/{shiftId}", "path": "/labor/v1/shifts/{shiftId}", "doc": "https://doc.toasttab.com/openapi/labor/operation/shiftsShiftIdGet/", "scope": "id", "source": "labor/v1/shifts"},
  {"endpoint": "labor/v1/timeEntries/{timeEntryId}", "path": "/labor/v1/timeEntries/{timeEntryId}", "doc": "https://doc.toasttab.com/openapi/labor/operation/timeEntriesTimeEntryIdGet/", "scope": "id", "source": "labor/v1/timeEntries"},
  {"endpoint": "kitchen/v1/published/prepStations/{guid}", "path": "/kitchen/v1/published/prepStations/{guid}", "doc": "https://doc.toasttab.com/openapi/kitchen/operation/prepStationsGuidGet/", "scope": "id", "source": "kitchen/v1/published/prepStations"},
  {"endpoint": "restaurants/v1/groups/{managementGroupGUID}/restaurants", "path": "/restaurants/v1/groups/{managementGroupGUID}/restaurants", "doc": "https://doc.toasttab.com/openapi/restaurants/operation/groupsManagementGroupGuidRestaurantsGet/", "scope": "id", "source": "__management_group__"},
  {"endpoint": "era/v1/metrics/day", "path": "/era/v1/metrics/day", "doc": "https://doc.toasttab.com/openapi/analytics/operation/postMetricsReportingDataSpecificTimeRangeRequest/", "scope": "era_request"},
  {"endpoint": "era/v1/metrics", "path": "/era/v1/metrics", "doc": "https://doc.toasttab.com/openapi/analytics/operation/postMetricsReportingDataCustomTimeRangeRequest/", "scope": "era_request"},
  {"endpoint": "era/v1/check/day", "path": "/era/v1/check/day", "doc": "https://doc.toasttab.com/openapi/analytics/operation/postCheckReportingDataSpecificTimeRangeRequest/", "scope": "era_request"},
  {"endpoint": "era/v1/labor/day", "path": "/era/v1/labor/day", "doc": "https://doc.toasttab.com/openapi/analytics/operation/postLaborReportingDataSpecificTimeRangeRequest/", "scope": "era_request"},
  {"endpoint": "era/v1/menu/day", "path": "/era/v1/menu/day", "doc": "https://doc.toasttab.com/openapi/analytics/operation/postMenuReportSpecificTimeRange/", "scope": "era_request"},
  {"endpoint": "era/v1/payout/day", "path": "/era/v1/payout/day", "doc": "https://doc.toasttab.com/openapi/analytics/operation/postPayoutReportSettledDateSpecificTimeRange/", "scope": "era_request"},
  {"endpoint": "era/v1/payout/payments/day", "path": "/era/v1/payout/payments/day", "doc": "https://doc.toasttab.com/openapi/analytics/operation/postPayoutReportPaymentsSpecificTimeRange/", "scope": "era_request"},
  {"endpoint": "era/v1/payout/sales-date/day", "path": "/era/v1/payout/sales-date/day", "doc": "https://doc.toasttab.com/openapi/analytics/operation/postPayoutReportSalesDateSpecificTimeRange/", "scope": "era_request"},
  {"endpoint": "era/v1/guest/payments/day", "path": "/era/v1/guest/payments/day", "doc": "https://doc.toasttab.com/openapi/analytics/operation/postGuestReportPaymentDateSpecificTimeRange/", "scope": "era_request"},
  {"endpoint": "era/v1/restaurants-information", "path": "/era/v1/restaurants-information", "doc": "https://doc.toasttab.com/openapi/analytics/operation/getManagementGroupRestaurantsInformation/", "scope": "none"},
  {"endpoint": "era/v1/check/{reportRequestGuid}", "path": "/era/v1/check/{reportRequestGuid}", "doc": "https://doc.toasttab.com/openapi/analytics/operation/getCheckReportingData/", "scope": "id", "source": "era/v1/check/day"},
  {"endpoint": "era/v1/guest/payments/{reportRequestGuid}", "path": "/era/v1/guest/payments/{reportRequestGuid}", "doc": "https://doc.toasttab.com/openapi/analytics/operation/getGuestByPaymentDateReportingData/", "scope": "id", "source": "era/v1/guest/payments/day"},
  {"endpoint": "era/v1/labor/{reportRequestGuid}", "path": "/era/v1/labor/{reportRequestGuid}", "doc": "https://doc.toasttab.com/openapi/analytics/operation/getLaborReportingData/", "scope": "id", "source": "era/v1/labor/day"},
  {"endpoint": "era/v1/menu/{reportRequestGuid}", "path": "/era/v1/menu/{reportRequestGuid}", "doc": "https://doc.toasttab.com/openapi/analytics/operation/getMenuReportingData/", "scope": "id", "source": "era/v1/menu/day"},
  {"endpoint": "era/v1/metrics/{reportRequestGuid}", "path": "/era/v1/metrics/{reportRequestGuid}", "doc": "https://doc.toasttab.com/openapi/analytics/operation/getMetricsReportingData/", "scope": "id", "source": "era/v1/metrics"},
  {"endpoint": "era/v1/metrics/{timeRange}/{reportRequestGuid}", "path": "/era/v1/metrics/{timeRange}/{reportRequestGuid}", "doc": "https://doc.toasttab.com/openapi/analytics/operation/getMetricsReportingDataSpecificTimeRange/", "scope": "id", "source": "era/v1/metrics/day"},
  {"endpoint": "era/v1/payout/{reportRequestGuid}", "path": "/era/v1/payout/{reportRequestGuid}", "doc": "https://doc.toasttab.com/openapi/analytics/operation/getPayoutSettledDateReportingData/", "scope": "id", "source": "era/v1/payout/day"},
  {"endpoint": "era/v1/payout/payments/{reportRequestGuid}", "path": "/era/v1/payout/payments/{reportRequestGuid}", "doc": "https://doc.toasttab.com/openapi/analytics/operation/getPayoutPaymentsReportingData/", "scope": "id", "source": "era/v1/payout/payments/day"},
  {"endpoint": "era/v1/payout/sales-date/{reportRequestGuid}", "path": "/era/v1/payout/sales-date/{reportRequestGuid}", "doc": "https://doc.toasttab.com/openapi/analytics/operation/getPayoutSalesDateReportingData/", "scope": "id", "source": "era/v1/payout/sales-date/day"},
 ];
 
// OpenAI Agents API performs native MCP tool discovery for supported models.
// Publish supported location-scoped GETs as fixed tools so the model loads only
// relevant provider operations instead of reading an endpoint catalogue.
const locationFamilies = /^(orders|menus|config|labor|cashmgmt|stock|kitchen|packaging|restaurant-availability|ordermgmt-config)\//;
export const TOAST_LIVE_READ_OPERATIONS = TOAST_READ_ENDPOINTS.filter(op =>
  op.scope !== "unsupported" && op.scope !== "era_request" &&
  (locationFamilies.test(op.endpoint) || op.endpoint === "restaurants/v1/restaurants/{restaurantGUID}"));

export function toastReadToolName(endpoint: string) {
  return "toast_" + endpoint.replace(/[^a-z0-9]+/gi, "_").replace(/^_+|_+$/g, "").toLowerCase();
}

const dateFormat="ISO-8601 with milliseconds and numeric offset, e.g. 2018-11-14T01:00:00.000-0000; URL encoding handled by transport.";
const dayFormat="Business date in yyyymmdd, using restaurant closeout hour.";
const orderParameters={
  businessDate:dayFormat,startDate:"Inclusive modified timestamp. "+dateFormat,
  endDate:"Exclusive modified timestamp. "+dateFormat,
  page:"One-based page number (first page 1).",pageSize:"Integer 1–100."
};
export const TOAST_READ_REQUEST_CONTRACTS:Readonly<Record<string,unknown>>={
 "orders/v2/ordersBulk":{query:orderParameters,selection:"Either one businessDate (opened/promised business day), or both startDate and endDate (order modification time; not order creation time). Historical modified-date intervals at most one month, requests spaced 5–10 seconds.",pagination:"Follow the provider Link response header rel=next using the returned nextPageQuery. This endpoint has no last link or total-result-count header; absence of rel=next is terminal even when the current page is full.",response:"Array of Order objects with checks, selections, payments and other original source fields."},
 "config/v2/menuItems":{query:{lastModified:dateFormat},pagination:"Use pageToken from the prior Toast-Next-Page-Token response header. Absence of the header is terminal.",response:"Array of MenuItem objects with their original source fields."},
 "kitchen/v1/published/prepStations":{query:{lastModified:dateFormat},pagination:"Use pageToken from the prior Toast-Next-Page-Token response header. Absence of the header is terminal.",response:"Array of PrepStation objects with their original source fields."},
 "orders/v2/orders":{query:orderParameters,deprecated:true,response:"Array of order identifiers, not detailed orders."},
 "labor/v1/timeEntries":{query:{businessDate:dayFormat,startDate:"Inclusive clock-in timestamp. "+dateFormat,endDate:"Exclusive clock-in timestamp. "+dateFormat,modifiedStartDate:dateFormat,modifiedEndDate:dateFormat,includeArchived:"Boolean string true/false; applicable to clock-in date ranges.",includeMissedBreaks:"Boolean string true/false; includes reported missed breaks in breaks array.",timeEntryIds:"One entry identifier (GUID)."},selection:"One businessDate, both startDate and endDate, both modifiedStartDate and modifiedEndDate, or timeEntryIds. Date range at most one month.",response:"Array of TimeEntry objects; inDate/outDate, businessDate, regularHours, overtimeHours, hourlyWage, employeeReference, breaks (paid, missed, waived, inDate, outDate), deleted, tips. Not a payroll register."},
 "labor/v1/shifts":{query:{startDate:dateFormat,endDate:dateFormat},selection:"Both dates; period at most one month.",response:"Scheduled shifts, not actual clock-in and break records."},
 "labor/v1/employees":{query:{},response:"Employee records for verified restaurant."},
 "cashmgmt/v1/deposits":{query:{businessDate:dayFormat},response:"Deposits recorded during one business day."},
 "cashmgmt/v1/entries":{query:{businessDate:dayFormat},response:"Cash entries recorded during one business day."}
};

