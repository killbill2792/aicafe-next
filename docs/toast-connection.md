# Toast connection

A café connects Toast in **Connections → Toast** with keys its owner makes in Toast. Employees then read it live (docs/toast-live-pagination-investigation.md). Nothing is written to Toast.

## How a café connects

Toast has no sign-in page an app can send an owner to. For a café's own use it offers [Standard API access](https://doc.toasttab.com/doc/devguide/devApiAccessCredentials.html) (checked 2026-12-29):

1. Toast Web, **Integrations → Toast API access → Manage credentials**, create new credentials of the type **Standard API**. It needs Restaurant Management Suite Essentials or higher, and the permission 8.4 Manage Integrations at each location.
2. Choose the scopes and the location. [Every scope](https://doc.toasttab.com/doc/devguide/devApiAccessScopes.html) of this type only reads. `restaurants:read` is needed: the app confirms the location with it.
3. Copy the client ID and the client secret. Toast's confirmation e-mail lists each location's GUID. There is no way to look the GUIDs up with these keys, so the owner enters it.

The app asks Toast before it saves anything: whether it accepts the keys, and whether they open that location. Only then does the database's own `toast_save_configuration` replace the saved keys, encrypted with `TOKEN_ENCRYPTION_KEY`. Toast's answer can take seconds, so the owner's access is checked again in the transaction that holds it while the rows are written. A café without a location of its own gets one with the name and time zone Toast gives.

## What the owner sees

| State | When |
|---|---|
| Connected | Toast answered just now for each confirmed location |
| Can't be reached | Toast, or the app's own saved connection, did not answer. It says nothing about whether Toast is connected |
| Reconnect | Toast answered that it doesn't accept the keys or the location. New keys can be entered, or the connection ended |
| Connect | Never connected, or disconnected. A café on another till sees this |

Disconnecting asks first. It ends every read at once: the row's state is `disconnected`, which each read and the lifecycle check already respect, and the running sign-in is dropped. The encrypted keys stay, so **Connect again** works without new ones. To end them for good, the owner deletes them in Toast.

Code: `src/integration/pos/toast/account.server.ts` over the same rows and client as every read, `Workforce.toastConnection`, `/api/workspace/toast`.
