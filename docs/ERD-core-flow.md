# Fabble CRM — Core Flow ERD (simplified)

A trimmed-down view of the data model showing only the primary business flow:
**customer → order → fulfillment (items / shipment) → inventory**. Log/audit
tables, marketing, automations, and the inbox are omitted — see
[`ERD.md`](./ERD.md) for the complete schema.

```mermaid
erDiagram
    customers {
        uuid id PK
        text phone UK "E.164 master identity key"
        text full_name
        int total_orders
        numeric total_spent
        text cod_risk_score
    }

    orders {
        uuid id PK
        text order_number UK
        uuid customer_id FK "-> customers.id"
        text channel
        text status
        text payment_method
        text payment_status
        numeric total
        text shipping_address
    }

    order_items {
        uuid id PK
        uuid order_id FK "-> orders.id (CASCADE)"
        uuid variant_id FK "-> variants.id"
        int quantity
        numeric unit_price
        numeric total
    }

    shipments {
        uuid id PK
        uuid order_id FK "-> orders.id"
        text courier
        text cn_number
        numeric cod_amount
        text status
        boolean cod_settled
    }

    products {
        uuid id PK
        text title
        text status
    }

    variants {
        uuid id PK
        uuid product_id FK "-> products.id (CASCADE)"
        text sku
        numeric price
    }

    inventory_levels {
        uuid id PK
        uuid variant_id FK "-> variants.id (CASCADE)"
        uuid location_id FK "-> locations.id (CASCADE)"
        int available
        int committed
    }

    locations {
        uuid id PK
        text name
    }

    customers       ||--o{ orders            : "places"
    orders          ||--o{ order_items       : "contains"
    orders          ||--o{ shipments         : "ships_via"
    products        ||--o{ variants          : "has"
    variants        ||--o{ order_items       : "ordered_as"
    variants        ||--o{ inventory_levels  : "stocked_as"
    locations       ||--o{ inventory_levels  : "holds"
```

## Reading this diagram

1. A **customer** (identified by phone, the master key) **places orders**.
2. Each **order** **contains order_items**, each pointing at a **variant** of a **product**.
3. Each **order ships via a shipment** (courier, CN number, COD amount/settlement).
4. Each **variant** is **stocked at locations** via `inventory_levels` (available/committed counts), which order fulfillment draws down.

This is the path that drives the Dashboard's Orders/Revenue charts, the order
funnel, and COD risk scoring. For everything else (webhooks, conversations,
marketing attribution, automations, audit log), see the full ERD.
