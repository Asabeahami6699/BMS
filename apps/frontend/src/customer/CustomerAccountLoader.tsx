import type { CSSProperties } from "react";

type Props = {
  logoUrl?: string;
  companyName: string;
  brandStyle?: CSSProperties;
};

export function CustomerAccountLoader({ logoUrl, companyName, brandStyle }: Props) {
  const initials = companyName.trim().slice(0, 2).toUpperCase() || "AA";
  return (
    <main
      className="cust-login cust-loader"
      style={brandStyle}
      role="status"
      aria-live="polite"
      aria-label="Loading account"
    >
      <div className="cust-loader__logo">
        {logoUrl ? <img src={logoUrl} alt="" /> : <span>{initials}</span>}
      </div>
    </main>
  );
}
