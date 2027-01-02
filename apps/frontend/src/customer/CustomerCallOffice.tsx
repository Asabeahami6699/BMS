import { useCustomerAccountStore } from "./stores/customerAccountStore";

export function officeTelHref(phone?: string): string | null {
  const cleaned = phone?.replace(/\s+/g, "") ?? "";
  return cleaned ? `tel:${cleaned}` : null;
}

export function CustomerCallOffice({
  label = "Call office",
  className = "cust-call-office"
}: {
  label?: string;
  className?: string;
}) {
  const status = useCustomerAccountStore((s) => s.status);
  const href = officeTelHref(status?.officePhone);
  if (!href) {
    return <p className="cust-call-office-note">Call the office if you need help.</p>;
  }
  return (
    <a className={className} href={href}>
      {label}
    </a>
  );
}
