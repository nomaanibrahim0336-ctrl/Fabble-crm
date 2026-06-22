# Fabble CRM — Entity Relationship Diagram (ERD)

Complete data model derived from the Supabase/PostgreSQL migrations in
`supabase/migrations`. Every application table, its key columns, and every
foreign-key relationship is shown.

- **PK** = primary key, **FK** = foreign key, **UK** = unique key/constraint.
- `auth.users` is Supabase Auth's built-in table (external to `public`).
- All tables have Row-Level Security enabled (RBAC via `profiles.role`).

```mermaid
erDiagram
    %% ----------------------------------------------------------------
    %% Identity & access
    %% ----------------------------------------------------------------
    auth_users {
        uuid id PK
        text email
    }

    profiles {
        uuid id PK "FK -> auth.users.id (CASCADE)"
        text full_name
        text role "owner|manager|agent|viewer"
        boolean is_active
        timestamptz created_at
        timestamptz updated_at
    }

    audit_log {
        uuid id PK
        uuid user_id "no FK (system/worker rows)"
        text action
        text entity_type
        uuid entity_id
        jsonb before
        jsonb after
        timestamptz created_at
    }

    %% ----------------------------------------------------------------
    %% Integrations & webhooks
    %% ----------------------------------------------------------------
    integrations {
        uuid id PK
        text provider "shopify|meta_ads|whatsapp|manychat|leopards|tcs|postex|trax|website"
        text display_name
        text status "connected|disconnected|error|expired"
        text auth_type "oauth2|api_key|token"
        bytea credentials_encrypted "AES-256-GCM"
        text_array scopes
        text external_account_id
        timestamptz token_expires_at
        timestamptz last_sync_at
        text last_error
        uuid connected_by FK "-> profiles.id (SET NULL)"
        timestamptz created_at
        timestamptz updated_at
    }

    webhook_events {
        uuid id PK
        text provider
        text topic
        text external_id "UK(provider,external_id)"
        jsonb payload
        boolean signature_valid
        text status "received|processing|processed|failed|skipped"
        text error
        timestamptz processed_at
        timestamptz created_at
        timestamptz updated_at
    }

    %% ----------------------------------------------------------------
    %% CRM core
    %% ----------------------------------------------------------------
    customers {
        uuid id PK
        text phone UK "E.164 master identity key"
        text phone_secondary
        text full_name
        text email
        text city
        text address
        text shopify_customer_id
        text manychat_subscriber_id
        text wa_id
        text instagram_username
        text facebook_psid
        text source
        text_array tags
        int total_orders
        numeric total_spent
        int total_returned
        text cod_risk_score "low|medium|high|blocked"
        text notes
        timestamptz last_order_at
        timestamptz last_contact_at
        timestamptz created_at
        timestamptz updated_at
    }

    %% ----------------------------------------------------------------
    %% Catalog & inventory
    %% ----------------------------------------------------------------
    products {
        uuid id PK
        text shopify_product_id UK
        text title
        text status "active|draft|archived"
        text product_type
        text vendor
        text image_url
        timestamptz deleted_at "soft delete"
        timestamptz created_at
        timestamptz updated_at
    }

    variants {
        uuid id PK
        uuid product_id FK "-> products.id (CASCADE)"
        text shopify_variant_id UK
        text shopify_inventory_item_id UK
        text sku
        text option1 "color"
        text option2 "size"
        numeric price
        numeric cost
        text barcode
        timestamptz deleted_at "soft delete"
        timestamptz created_at
        timestamptz updated_at
    }

    locations {
        uuid id PK
        text shopify_location_id UK
        text name
        boolean is_default
        timestamptz created_at
        timestamptz updated_at
    }

    inventory_levels {
        uuid id PK
        uuid variant_id FK "-> variants.id (CASCADE)"
        uuid location_id FK "-> locations.id (CASCADE)"
        int available
        int committed
        int reorder_point
        timestamptz created_at
        timestamptz updated_at
    }

    inventory_movements {
        uuid id PK
        uuid variant_id FK "-> variants.id"
        uuid location_id FK "-> locations.id"
        int delta
        text reason "sale|return|restock|correction|damage"
        text reference_type "order|shipment|manual"
        uuid reference_id
        uuid user_id "no FK"
        timestamptz created_at
    }

    %% ----------------------------------------------------------------
    %% Orders
    %% ----------------------------------------------------------------
    orders {
        uuid id PK
        text order_number UK "HUB-1001"
        text shopify_order_id UK
        uuid customer_id FK "-> customers.id"
        text channel "shopify|instagram_dm|whatsapp|facebook|manual"
        text status "new..delivered..returned..refunded"
        text payment_method "cod|bank_transfer|card|easypaisa|jazzcash"
        text payment_status "pending|paid|cod_collected|refunded"
        numeric subtotal
        numeric shipping_fee
        numeric discount
        numeric total
        text shipping_name
        text shipping_phone
        text shipping_address
        text shipping_city
        text confirmation_method
        timestamptz confirmed_at
        jsonb attribution "utm/ad ids -> True ROAS"
        text internal_notes
        text cancelled_reason
        timestamptz deleted_at "soft delete"
        timestamptz created_at
        timestamptz updated_at
    }

    order_items {
        uuid id PK
        uuid order_id FK "-> orders.id (CASCADE)"
        uuid variant_id FK "-> variants.id"
        text title
        text sku
        int quantity
        numeric unit_price
        numeric total
        timestamptz created_at
        timestamptz updated_at
    }

    order_timeline {
        uuid id PK
        uuid order_id FK "-> orders.id (CASCADE)"
        text event
        jsonb detail
        text actor "system|webhook|user:<id>"
        timestamptz created_at
    }

    %% ----------------------------------------------------------------
    %% Shipments / courier
    %% ----------------------------------------------------------------
    shipments {
        uuid id PK
        uuid order_id FK "-> orders.id"
        text courier "leopards|tcs|postex|trax|mnp|other"
        text cn_number "consignment/tracking no"
        text label_url
        numeric cod_amount "= orders.total at booking"
        int weight_grams
        int pieces
        text status "normalized enum"
        text status_raw "courier raw string"
        timestamptz delivered_at
        timestamptz returned_at
        boolean cod_settled
        timestamptz cod_settled_at
        jsonb tracking_history
        timestamptz last_polled_at
        text customer_address
        text customer_phone
        text customer_city
        text shipper_name
        text shipper_phone
        text shipper_address
        text shipper_city
        timestamptz created_at
        timestamptz updated_at
    }

    %% ----------------------------------------------------------------
    %% Unified inbox
    %% ----------------------------------------------------------------
    conversations {
        uuid id PK
        uuid customer_id FK "-> customers.id"
        text channel "whatsapp|instagram|facebook|manychat"
        text external_thread_id "UK(channel,external_thread_id)"
        text status "open|pending|resolved|snoozed"
        uuid assigned_to FK "-> profiles.id (SET NULL)"
        timestamptz last_message_at
        text last_message_preview
        int unread_count
        timestamptz last_inbound_at "24h WA window"
        timestamptz created_at
        timestamptz updated_at
    }

    messages {
        uuid id PK
        uuid conversation_id FK "-> conversations.id (CASCADE)"
        text direction "inbound|outbound"
        text sender "customer|agent:<id>|bot|automation"
        text type "text|image|template|audio|order_card"
        text body
        text media_url
        text external_message_id UK
        text status "sent|delivered|read|failed"
        timestamptz sent_at
        timestamptz created_at
        timestamptz updated_at
    }

    canned_responses {
        uuid id PK
        text title
        text body
        text language "en|ur"
        uuid created_by FK "-> profiles.id (SET NULL)"
        timestamptz created_at
        timestamptz updated_at
    }

    %% ----------------------------------------------------------------
    %% Marketing
    %% ----------------------------------------------------------------
    ad_accounts {
        uuid id PK
        uuid integration_id FK "-> integrations.id (SET NULL)"
        text meta_ad_account_id UK "act_XXXX"
        text name
        text currency
        timestamptz created_at
        timestamptz updated_at
    }

    campaigns {
        uuid id PK
        uuid ad_account_id FK "-> ad_accounts.id (CASCADE)"
        text meta_campaign_id UK
        text name
        text objective
        text status "ACTIVE|PAUSED|ARCHIVED"
        numeric daily_budget
        timestamptz created_at
        timestamptz updated_at
    }

    ad_insights_daily {
        uuid id PK
        date date "UK(date,level,meta_object_id)"
        text level "campaign|adset|ad"
        text meta_object_id
        uuid campaign_id FK "-> campaigns.id (SET NULL)"
        numeric spend
        bigint impressions
        int clicks
        numeric ctr
        numeric cpm
        int purchases
        numeric purchase_value
        int messaging_conversations
        timestamptz created_at
        timestamptz updated_at
    }

    manychat_flows {
        uuid id PK
        text manychat_flow_id UK
        text name
        text channel
        timestamptz created_at
        timestamptz updated_at
    }

    wa_templates {
        uuid id PK
        text name
        text language "en|ur"
        text category "UTILITY|MARKETING"
        text body
        text_array variables
        text meta_template_id
        text status "APPROVED|PENDING|REJECTED"
        timestamptz created_at
        timestamptz updated_at
    }

    %% ----------------------------------------------------------------
    %% Automations
    %% ----------------------------------------------------------------
    automation_rules {
        uuid id PK
        text name
        text trigger "order.created|shipment.delivered|cart.abandoned|..."
        jsonb conditions
        jsonb actions
        boolean is_active
        int run_count
        timestamptz created_at
        timestamptz updated_at
    }

    automation_runs {
        uuid id PK
        uuid rule_id FK "-> automation_rules.id (CASCADE)"
        uuid entity_id "order/shipment/checkout"
        text status "success|failed|skipped"
        jsonb detail
        timestamptz created_at
    }

    %% ----------------------------------------------------------------
    %% Checkouts (abandoned cart)
    %% ----------------------------------------------------------------
    checkouts {
        uuid id PK
        text shopify_checkout_id UK
        text cart_token
        text email
        text phone
        uuid customer_id FK "-> customers.id"
        numeric total
        text currency
        jsonb line_items
        text abandoned_checkout_url
        jsonb attribution
        timestamptz shopify_created_at
        timestamptz shopify_updated_at
        timestamptz completed_at
        timestamptz recovery_sent_at
        timestamptz created_at
        timestamptz updated_at
    }

    %% ----------------------------------------------------------------
    %% App settings (singleton)
    %% ----------------------------------------------------------------
    app_settings {
        boolean id PK "singleton = true"
        text app_name
        text app_tagline
        text logo_url
        text background_image_url
        smallint background_opacity "0-100"
        timestamptz updated_at
        uuid updated_by FK "-> profiles.id (SET NULL)"
    }

    %% ================================================================
    %% Relationships
    %% ================================================================
    auth_users       ||--|| profiles            : "is"
    profiles         ||--o{ integrations         : "connected_by"
    profiles         ||--o{ conversations        : "assigned_to"
    profiles         ||--o{ canned_responses     : "created_by"
    profiles         ||--o{ app_settings         : "updated_by"

    integrations     ||--o{ ad_accounts          : "has"
    ad_accounts      ||--o{ campaigns            : "has"
    campaigns        ||--o{ ad_insights_daily    : "reports"

    products         ||--o{ variants             : "has"
    variants         ||--o{ inventory_levels     : "stocked_as"
    locations        ||--o{ inventory_levels     : "holds"
    variants         ||--o{ inventory_movements  : "moves"
    locations        ||--o{ inventory_movements  : "at"
    variants         ||--o{ order_items          : "ordered_as"

    customers        ||--o{ orders               : "places"
    customers        ||--o{ conversations        : "talks_in"
    customers        ||--o{ checkouts            : "starts"

    orders           ||--o{ order_items          : "contains"
    orders           ||--o{ order_timeline       : "logs"
    orders           ||--o{ shipments            : "ships_via"

    conversations    ||--o{ messages             : "contains"

    automation_rules ||--o{ automation_runs      : "executes"
```

## Relationship summary

| Parent | Child | FK column | On delete | Cardinality |
|---|---|---|---|---|
| auth.users | profiles | profiles.id | CASCADE | 1 : 1 |
| profiles | integrations | connected_by | SET NULL | 1 : N |
| profiles | conversations | assigned_to | SET NULL | 1 : N |
| profiles | canned_responses | created_by | SET NULL | 1 : N |
| profiles | app_settings | updated_by | SET NULL | 1 : N |
| integrations | ad_accounts | integration_id | SET NULL | 1 : N |
| ad_accounts | campaigns | ad_account_id | CASCADE | 1 : N |
| campaigns | ad_insights_daily | campaign_id | SET NULL | 1 : N |
| products | variants | product_id | CASCADE | 1 : N |
| variants | inventory_levels | variant_id | CASCADE | 1 : N |
| locations | inventory_levels | location_id | CASCADE | 1 : N |
| variants | inventory_movements | variant_id | — | 1 : N |
| locations | inventory_movements | location_id | — | 1 : N |
| variants | order_items | variant_id | — | 1 : N |
| customers | orders | customer_id | — | 1 : N |
| customers | conversations | customer_id | — | 1 : N |
| customers | checkouts | customer_id | — | 1 : N |
| orders | order_items | order_id | CASCADE | 1 : N |
| orders | order_timeline | order_id | CASCADE | 1 : N |
| orders | shipments | order_id | — | 1 : N |
| conversations | messages | conversation_id | CASCADE | 1 : N |
| automation_rules | automation_runs | rule_id | CASCADE | 1 : N |

## Standalone tables (no foreign keys)

These are populated by webhooks/sync jobs or are reference data, and link to
other entities only by soft reference (e.g. `audit_log.entity_id`,
`automation_runs.entity_id`, `inventory_movements.reference_id`,
`webhook_events.external_id`) rather than enforced FKs:

- **audit_log** — append-only write trail (`entity_type` + `entity_id` soft ref)
- **webhook_events** — raw inbound webhook log (idempotency via `provider`+`external_id`)
- **wa_templates** — WhatsApp templates mirrored from the WABA
- **manychat_flows** — ManyChat flow registry

## Notes

- **Phone is the master identity key.** `customers.phone` (E.164) is uniquely
  indexed; Shopify, WhatsApp, ManyChat and courier identities all merge into one
  customer row.
- **Soft deletes** (`deleted_at`) exist on `orders`, `products`, and `variants`
  so deleted records remain auditable.
- **Append-only ledgers** (no `updated_at`): `audit_log`, `inventory_movements`,
  `order_timeline`, `automation_runs`.
- **Marketing attribution chain** for True ROAS:
  `orders.attribution` (utm/ad ids) ⇄ `ad_insights_daily` (spend) via the
  `campaigns` → `ad_accounts` → `integrations` hierarchy.
