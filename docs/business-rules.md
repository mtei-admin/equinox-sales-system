# Business rules

**Status:** approved.

## Chain and lineage

Sales Order → Invoice → ATW/DR → Withdrawal Slip.

- One SO : many invoices. One invoice : many ATW/DR. One ATW line can be withdrawn in more than one slip, and the issued quantities cannot exceed that line.
- SO items from item master. Invoice items from SO items. ATW items from invoice items. WS items from ATW items (full copy of the ATW).
- ATW and DR share `atw_documents.document_type`.
- InvoiceNumber is typed. Snapshots are frozen on create.

## Quantity

```
SO remaining = SO qty − sum(non-cancelled invoice qty on that SO item)
Invoice remaining = invoice qty − sum(non-cancelled ATW qty on that invoice item)
```

Reject over-allocation. Concurrent users: row locks in RPCs.

## Totals

- `Amount = Quantity × UnitPrice`
- SO/ATW/WS: `TotalAmount = Amount`
- Invoice: `TotalAmount = Amount + TaxAmount` (tax typed, no rate table)
- Header totals = sums of lines

## Status

| Document | Draft | Released | Terminal |
| --- | --- | --- | --- |
| SO | `draft` | `open` | `closed`, `cancelled` |
| Invoice | `draft` | `posted` | `cancelled` |
| ATW/DR | `draft` | `released` | `cancelled` |
| WS | `draft` | `issued` | `cancelled` |
| Inventory adjustment | `draft` | `posted` | `cancelled` |
| Customer/Item/User/Warehouse | — | `active` | `inactive` |

Next document only from released status. Drafts editable via RPC. Posted/issued lines are not edited; correction is cancel + new document if remaining qty allows.

Cancel is a status change (not delete). Blocked if a non-cancelled child exists. Cancelling a WS allows a new WS on that ATW (D20).

SO `closed` when remaining qty is 0 on all lines; may return to `open` if an invoice is cancelled.

## Inventory

- On-hand = sum of posted movements (adjustments and issued withdrawal slips).
- Reserved = quantity on **open** or **closed** sales orders that has not been issued on a withdrawal slip. Draft SO does not reserve.
- Available = on-hand − reserved. Available cannot go negative.
- Opening an SO is rejected if any item’s required qty exceeds available.
- Physical stock decreases when a withdrawal slip is **issued**. Cancelling an issued slip restores on-hand and reserved.
- Adjustments are documents (`draft` / `posted` / `cancelled`). Posting writes movements. DAVAO (MAIN) is the default warehouse. The original Main warehouse is inactive.
- A posted receiving report writes a positive `receiving_report` movement for **good** quantity only. Damaged quantity is a discrepancy and is not usable stock. Cancelling a posted receiving report writes a reversing movement and does not delete the original.

## Purchasing

Supplier → Purchase Order → Bill of Lading → Receiving Report → stock on hand.

- Supplier code is server-generated and unique. Inactive suppliers are not deleted.
- Purchase order approval does not change inventory. A bill of lading does not change inventory until a receiving report is posted.
- One purchase order can have many bills of lading. One bill of lading can have many receiving reports. Partial shipment and partial receiving are allowed.
- Posted BOL shipped quantity cannot exceed remaining PO quantity. Two drafts may be saved; the second post fails if the remaining quantity was already taken.
- Short, damaged, and excess receipts require remarks and stay open until resolved. Shipped quantity on the BOL is not rewritten. A purchase order is `completed` only when every line is fully shipped, received quantity plus accepted or resolved short quantity covers the order, and no discrepancy is still open.
- `closed` blocks new bills of lading and receiving reports. Cancelled numbers are not reused.

## Roles

| Role | SO / Invoice / ATW | WS | Inventory | Master data | PO / BOL | Receiving / variances | Reports | Users |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| admin | write | write | write | write | write | write | yes | manage |
| sales | write | no | stock read | customers and items | read | no | no | no |
| warehouse | ATW read | write | write | no | no | write | no | no |
| accounting | read | read | stock read | no | read | read | yes | no |

A proposal quotation uses the same customer, delivery, term, reference, order type, sales employee, remarks, and item lines as a sales order. Creating or editing it does not change inventory commitments. Create Sales Order copies that quotation once, and repeating the action returns the same sales order. Sales orders commit quantity when opened, including when available is zero or short. Sales orders and bills of lading stay warehouse-independent. Each ATW/DR line names the warehouse that holds its quantity. Cancelling an ATW/DR returns that quantity to unallocated. Company committed is allocated plus unallocated, counted once. Company available = company on hand − company committed and may be negative. A selected warehouse shows its on hand, its allocated commitment, and available = that on hand − that allocation. Incoming stays company-wide. A receiving report posts good quantity only to its one warehouse. Each damaged unit is recorded by barcode or serial at that warehouse, on hold, reason Damaged, and is excluded from sellable on hand. Approving the variance does not release it. Returning it to the supplier keeps the serial and does not reduce sellable on hand again. A recorded shortage stays incoming while the supplier still owes that quantity. Approve Shortage Settlement requires an explicit quantity and reduces incoming by only that quantity. A blank quantity does not settle the shortage. Historical accepted and resolved shortage rows keep their settled quantities. A confirmed damaged-unit replacement is one linked bill of lading; its outstanding quantity is incoming, and on hand increases only when that bill is received. A shortage can be recorded for the outstanding balance when nothing further will arrive. It creates no stock. Incoming stays until an approved credit or cancellation settles that quantity. Incoming stock is outstanding quantity on posted, in-transit, arrived, and partially received bills of lading, after physical receipts (including damaged) and after accepted or resolved shortages. Voided variances stay on file and are left out of those totals. A withdrawal slip has one warehouse and may issue part of the ATW/DR lines for that warehouse. Issuing it is the commitment release: it writes one negative movement and the same quantity leaves both the sales-order commitment and the warehouse allocation. Cancelling an issued slip writes the opposite movement and restores that commitment. Posting the same slip again is rejected.

There is no per-user warehouse assignment. Stock transfers between branches are not part of this release. Opening stock that was on Main is on DAVAO (MAIN). The old Main warehouse is inactive. Cagayan de Oro, Cebu, and Manila are unchanged.

## Out of scope (v1)

A customer has a delivery address and payment terms of COD, 15 DAYS, 30 DAYS, 45 DAYS, 60 DAYS, or CUSTOM. CUSTOM requires the term text. Contact numbers are a list with no fixed limit. A new ATW/DR defaults the customer delivery address, the form can change it, and that address is stored on the document. Changing the customer later does not change addresses already saved on ATW/DR documents. Open and closed sales orders are actual orders. Draft sales orders, cancelled sales orders, and proposal quotations do not reset customer activity. A customer is marked inactive when three calendar months have passed since the last qualifying order date, or since the customer was created when there has never been one. Setting the customer back to Active records that date, and the next evaluation does not inactivate them again until three calendar months after it.

An administrator can import customers and items from an Excel workbook. The import matches the customer or item id, previews each row, and saves the batch together. Create only is the default. A blank cell keeps the current value, and CLEAR removes an optional value. Item import does not change stock quantities, inventory-unit serials, or warehouse balances. Sales still creates and edits customers and items on the regular forms.

Payments/AR/credit limit, official letterhead and logo, stock transfers, and supplier-credit documents are not in this release. Invoice, ATW/DR, and withdrawal slip can be printed from their stored snapshots.
