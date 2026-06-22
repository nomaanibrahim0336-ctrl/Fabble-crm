# Fabble CRM — Use Case Diagram

Derived from the RBAC capability matrix (`packages/shared/src/rbac.ts`, spec
section 7) and the route/webhook structure under `apps/web/src/app`. Four
internal roles plus three external system actors interact with the CRM.

- **Roles**: Owner, Manager, Agent, Viewer — strictly nested permissions
  (Owner ⊇ Manager ⊇ Agent ⊇ Viewer for every capability below).
- **External actors**: Shopify, WhatsApp/ManyChat, Courier (Leopards/TCS/PostEx/Trax) —
  drive the system via inbound webhooks, not the UI.

```mermaid
graph LR
    Owner(["👤 Owner"])
    Manager(["👤 Manager"])
    Agent(["👤 Agent"])
    Viewer(["👤 Viewer"])
    Shopify(["🛒 Shopify"])
    Chat(["💬 WhatsApp / ManyChat"])
    Courier(["🚚 Courier API"])

    subgraph CRM["Fabble CRM"]
        UC_View(("View dashboard, orders,\ncustomers, inventory"))
        UC_OrderEdit(("Confirm / edit order,\nbook courier"))
        UC_OrderDelete(("Delete order"))
        UC_CustEdit(("Edit customer\n(notes, tags, COD risk)"))
        UC_InboxSend(("Send inbox message"))
        UC_InvAdjust(("Adjust inventory"))
        UC_ProdWrite(("Create / edit product"))
        UC_ProdDelete(("Delete product"))
        UC_AdsWrite(("Pause campaign /\nchange ad budget"))
        UC_AutoEdit(("Create / edit\nautomation rule"))
        UC_IntManage(("Connect / disconnect\nintegration"))
        UC_CodSettle(("Mark COD settled"))
        UC_TeamManage(("Manage team\n(roles, invites)"))

        UC_OrderWebhook(("Push order / customer\n/ checkout events"))
        UC_ChatWebhook(("Push inbound message,\nreceive outbound"))
        UC_ShipWebhook(("Push tracking status\n/ POD update"))
    end

    Owner --> UC_View
    Owner --> UC_OrderEdit
    Owner --> UC_OrderDelete
    Owner --> UC_CustEdit
    Owner --> UC_InboxSend
    Owner --> UC_InvAdjust
    Owner --> UC_ProdWrite
    Owner --> UC_ProdDelete
    Owner --> UC_AdsWrite
    Owner --> UC_AutoEdit
    Owner --> UC_IntManage
    Owner --> UC_CodSettle
    Owner --> UC_TeamManage

    Manager --> UC_View
    Manager --> UC_OrderEdit
    Manager --> UC_CustEdit
    Manager --> UC_InboxSend
    Manager --> UC_InvAdjust
    Manager --> UC_ProdWrite
    Manager --> UC_AdsWrite
    Manager --> UC_AutoEdit
    Manager --> UC_CodSettle

    Agent --> UC_View
    Agent --> UC_OrderEdit
    Agent --> UC_CustEdit
    Agent --> UC_InboxSend

    Viewer --> UC_View

    Shopify --> UC_OrderWebhook
    Chat --> UC_ChatWebhook
    Courier --> UC_ShipWebhook
```

## Role capability table

| Capability | Owner | Manager | Agent | Viewer |
|---|---|---|---|---|
| View dashboard / orders / customers / inventory | ✅ | ✅ | ✅ | ✅ |
| Confirm / edit order, book courier | ✅ | ✅ | ✅ | — |
| Delete order | ✅ | — | — | — |
| Edit customer (notes, tags, COD risk) | ✅ | ✅ | ✅ | — |
| Send inbox message | ✅ | ✅ | ✅ | — |
| Adjust inventory | ✅ | ✅ | — | — |
| Create / edit product | ✅ | ✅ | — | — |
| Delete product | ✅ | — | — | — |
| Pause campaign / change ad budget | ✅ | ✅ | — | — |
| Create / edit automation rule | ✅ | ✅ | — | — |
| Connect / disconnect integration | ✅ | — | — | — |
| Mark COD settled | ✅ | ✅ | — | — |
| Manage team (roles, invites) | ✅ | — | — | — |

## External actors (webhook-driven, not UI users)

| Actor | Entry point | Use case |
|---|---|---|
| **Shopify** | `/api/webhooks/shopify` | Pushes order/customer/checkout/product create-update-delete events, kept in sync via `webhook_events` + identity resolution by phone. |
| **WhatsApp / ManyChat** | `/api/webhooks/whatsapp`, `/api/webhooks/manychat`, `/api/inbound/*` | Pushes inbound DMs into the unified inbox (`conversations`/`messages`); agents reply, which the CRM sends back out through the same channel. |
| **Courier (Leopards/TCS/PostEx/Trax)** | `/api/webhooks/leopards`, plus polling in `/api/shipments/sync` | Pushes tracking status changes and proof-of-delivery, updating `shipments.status`/`tracking_history`. |

## Notes

- Capabilities are enforced at three layers (per `rbac.ts`'s header comment):
  Supabase RLS policies → API route `requireRole()` guards → UI
  hiding/disabling of controls. This diagram reflects the single source of
  truth (the capability matrix), so all three layers agree.
- `view` is the only capability every role holds — Viewer is strictly
  read-only across the entire app.
- External actors never authenticate as a `profiles` role; their webhook
  calls are verified by provider-specific signature checks
  (`webhook_events.signature_valid`) instead of RBAC.
