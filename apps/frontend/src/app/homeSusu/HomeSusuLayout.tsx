import type { ReactNode } from "react";
import { Link } from "react-router-dom";

type Props = {
  title: string;
  subtitle?: string;
  backTo?: string;
  backLabel?: string;
  actions?: ReactNode;
  children: ReactNode;
};

export function HomeSusuLayout({ title, subtitle, backTo, backLabel, actions, children }: Props) {
  return (
    <div className="hs-module">
      <header className="hs-hero">
        <div className="hs-hero__glow" aria-hidden />
        <div className="hs-hero__content">
          {backTo ? (
            <Link to={backTo} className="hs-back">
              {backLabel ?? "Groups"}
            </Link>
          ) : (
            <p className="hs-hero__eyebrow">Household ROSCA</p>
          )}
          <h2>{title}</h2>
          {subtitle ? <p className="hs-hero__subtitle">{subtitle}</p> : null}
        </div>
        {actions ? <div className="hs-hero__actions">{actions}</div> : null}
      </header>
      <div className="hs-body">{children}</div>
    </div>
  );
}
