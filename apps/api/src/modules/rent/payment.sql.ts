/**
 * The Payment shape of the API contract. Aliases: pay (payments), i (invoices), t (tenants),
 * u (units), p (properties). There is no card data to select: none is stored.
 */
export const PAYMENT_SELECT = `
  SELECT pay.id, pay.payment_no, pay.invoice_id, i.invoice_no, t.full_name AS tenant_name,
         p.name || ' / ' || u.unit_number AS unit_label, pay.amount, pay.currency, pay.mode, pay.method, pay.status,
         pay.gateway, pay.gateway_order_id, pay.gateway_payment_id, pay.reference, pay.paid_on, pay.failure_reason,
         pay.captured_at, pay.refunded_amount, pay.receipt_no, pay.is_duplicate, pay.created_at
  FROM payments pay
  JOIN invoices i ON i.id = pay.invoice_id
  JOIN tenants t ON t.id = pay.payer_tenant_id
  JOIN units u ON u.id = i.unit_id
  JOIN properties p ON p.id = u.property_id
  WHERE TRUE`;
