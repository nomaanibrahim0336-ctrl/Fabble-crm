export const metadata = { title: "Privacy Policy — Fabble CRM" };

export default function PrivacyPolicyPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-12 text-sm leading-relaxed">
      <h1 className="text-2xl font-bold tracking-tight">Privacy Policy</h1>
      <p className="text-muted-foreground">Last updated: {new Date().toISOString().slice(0, 10)}</p>

      <p>
        Fabble CRM ("we", "us") is an internal operations tool used to manage orders, customers,
        and customer conversations (including WhatsApp) for our store. This page describes how we
        handle data processed through the app.
      </p>

      <h2 className="text-lg font-semibold">Information we collect</h2>
      <p>
        We process order, shipment, and customer contact information (such as name and phone
        number) that customers provide when placing orders or messaging us, including via the
        WhatsApp Business Platform.
      </p>

      <h2 className="text-lg font-semibold">How we use information</h2>
      <p>
        Information is used solely to fulfil orders, provide customer support, and operate
        related business workflows (e.g. shipment tracking, automated order updates). We do not
        sell customer data to third parties.
      </p>

      <h2 className="text-lg font-semibold">WhatsApp messaging</h2>
      <p>
        Messages exchanged with customers over WhatsApp are stored to maintain a record of
        customer communication and support order-related conversations. Message content is
        accessible only to authorised staff operating this CRM.
      </p>

      <h2 className="text-lg font-semibold">Data retention &amp; security</h2>
      <p>
        Data is stored using access-controlled cloud infrastructure. We take reasonable measures
        to protect data against unauthorised access, alteration, or disclosure.
      </p>

      <h2 className="text-lg font-semibold">Contact</h2>
      <p>
        For questions about this policy or your data, contact us at{" "}
        <a className="text-primary underline" href="mailto:delightfruitsandvegitables@gmail.com">
          delightfruitsandvegitables@gmail.com
        </a>
        .
      </p>
    </div>
  );
}
