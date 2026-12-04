# User guide

Equinox tracks sales from order through warehouse release.

## Sign in

Open the app and sign in with the email and password provided by an administrator. If you cannot sign in, an admin must confirm your Auth user and set the Equinox profile status to **active**.

## Roles

| Role | What you do in Equinox |
| --- | --- |
| Admin | Users, master data (including warehouses and Excel import), purchasing, inventory adjustments, and all documents. |
| Sales | Customers and items, purchase orders and bills of lading (view), sales orders, invoices, ATW/DR, and stock on hand. Suppliers, warehouses, users, and Excel import stay with an administrator. |
| Warehouse | ATW/DR (view), withdrawal slips, receiving reports, variances, and stock on hand. |
| Accounting | Operational documents, variances, stock on hand, and reports. No master data and no users. |

## Typical day

1. **Customers** — Create or update the buyer: billing address, delivery address, TIN, terms, and contact numbers. Use **Add contact** for another number. Terms are COD, 15 DAYS, 30 DAYS, 45 DAYS, 60 DAYS, or CUSTOM. CUSTOM needs the term text. A customer with no open or closed sales order for three calendar months is marked inactive. Sales or an administrator sets Status back to Active; that starts a new three-month period. Drafts and quotations do not keep the customer active. Inactive customers stay in history.
2. **Items** — Maintain catalog name, brand, model, serial, and barcode. Editing an item does not change stock quantities. On-hand, commited, and available are shown on the item and on **Stock on hand**.
3. **Excel import** — An administrator downloads the customer or item template from the list page. Identifiers and phone numbers stay text so a leading zero remains. Separate contact numbers with semicolons. For a custom term, choose CUSTOM and enter the term. A blank cell keeps the current value. Type CLEAR to remove an optional value. Create only is the default. Choose Create and update before changing a matched record. The item workbook does not change stock, inventory serials, or warehouse balances.
4. **Proposal quotations and sales orders** — A proposal quotation uses the same customer and line fields as a sales order and does not commit inventory. Create sales order on the quotation copies it once; doing it again opens that same sales order. A sales order can also be created directly. Save it as draft, then open. Opening commits the quantity even when available is short. The order itself has no warehouse. Open orders can be invoiced up to remaining quantity.
5. **Invoices** — Create from an open order. Invoice quantity cannot exceed remaining SO quantity. Cancelled invoices return remaining quantity. Inventory committed does not change at invoice.
6. **ATW / DR** — Create from a posted invoice and confirm the source warehouse. The delivery address starts from the customer and can be edited; the document keeps the address you save. Choose ATW or Delivery Receipt. Quantity cannot exceed remaining invoice quantity. Partial and multiple documents are allowed, including across warehouses. Quantity not placed on an ATW/DR stays unallocated. Release so warehouse can pick. Cancelling the document returns its allocation to unallocated.
7. **Withdrawal slips** — Warehouse loads a released ATW or DR and saves a draft for one warehouse. The quantity can be less than the ATW/DR line. A later slip can take what remains. **Issue** when the pick is complete. Issue checks that warehouse's allocation and on-hand stock, then on-hand decreases and the same quantity leaves both the sales-order commitment and the warehouse allocation. Cancelling an issued slip puts the quantity back. Issuing the same slip twice is rejected.
8. **Inventory** — Warehouse or admin posts adjustments (increase for receipts/opening stock, decrease for counts/write-offs). A decrease cannot take available below zero. Posted receiving reports also increase on-hand by the good quantity.
9. **Purchasing** — Admin maintains suppliers and purchase orders. Approve a purchase order, then create and post a bill of lading for the quantity still to ship. Warehouse starts **New receiving report** from Receiving reports, chooses one open bill, including a linked replacement bill, and selects exactly one warehouse. Posting the receiving report adds good quantity to stock at that warehouse. Enter one barcode or serial for each damaged unit; those units stay on hold at the receiving warehouse and cannot be withdrawn. A smaller receipt can stay open for a later receiving report. From Receiving reports or Variances, use **Record shortage** when the missing quantity will not arrive, including when nothing more is received and no receiving report is needed. That shortage needs remarks and stays incoming. **Approve Shortage Settlement** asks for the quantity and a confirmation; a blank quantity does not settle the balance. Only the entered quantity leaves incoming. Accepted and resolved shortage rows keep the quantity already settled. Damaged and excess lines also need remarks. Return damaged units to the supplier from the receiving report; sellable on hand does not drop a second time. Choosing Replacement expected on a damaged variance creates one linked bill of lading. Receive that bill from New receiving report to add the accepted units to stock. Cancel a posted receiving report to reverse its stock effect when nothing downstream has used it. The original report, the original movement, and the voided variance stay on file. If Stock on Hold cannot be loaded, the stock page shows Unavailable instead of zero.
10. **Reports** — Remaining SO qty, remaining posted-invoice qty, released ATW/DR without a non-cancelled withdrawal slip, and open purchase orders. Filter sales reports by date, customer, document number, status, and sales employee. The same sales filters are available on the dashboard.

## Status meanings

- **Draft** — still editable (sales orders, invoices, ATW/DR, withdrawal slips, inventory adjustments).
- **Open / Posted / Released / Issued** — next document in the chain may be created. Open sales orders cannot be line-edited.
- **Closed** — sales order remaining quantity is 0.
- **Cancelled** — stopped; remaining quantity on the parent is restored.

## Printing

Open an invoice, ATW/DR, or withdrawal slip and choose **Print**. The print page uses the customer, address, and line details stored on that document. The top of the page is left blank for the company letterhead and logo. A cancelled document is marked cancelled. The invoice print is a copy; the number is still the pre-printed invoice number.

**Stock on hand** has **Download Excel**, **Download PDF**, and **Print**. The download uses the warehouse selected on the screen. A selected warehouse lists that warehouse's on hand, committed, available, and stock on hold. Incoming is labeled company-wide. If stock on hold cannot be loaded, the export says Unavailable. **Reports** has the same Excel and PDF downloads for the active date, customer, document number, status, and sales-employee filters. Open purchase orders in that download are the full open list.

## Install the app

Equinox can be installed from the browser. On a phone, use the browser menu and choose **Install app** or **Add to Home Screen**. The icon is a placeholder until the company logo is added. Installed Equinox still needs a connection: orders, invoices, and stock are not stored on the device. If the network is down, the app shows an offline message.

## Users (admin)

Open **Users**, invite or list Auth users, set role, and deactivate people who should no longer sign in. Open a user to **reset their password** (admin only). The new password is stored in Supabase Auth, not in Equinox. Invite and password reset need `SUPABASE_SERVICE_ROLE_KEY` on the server (Vercel or `.env.local`). The first account in a new project is automatically **admin**.
