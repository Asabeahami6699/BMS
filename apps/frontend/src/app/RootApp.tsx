import { parseTenantSubdomain } from "@bms/shared";
import { Navigate, Route, Routes } from "react-router-dom";
import { ProtectedRoute } from "../auth/ProtectedRoute";
import { LandingPage } from "../pages/LandingPage";
import { LoginPage } from "../pages/LoginPage";
import { FaqPage } from "../pages/marketing/FaqPage";
import { MARKETING_PAGES } from "../pages/marketing/siteMeta";
import { MarketingSolutionPage } from "../pages/marketing/MarketingSolutionPage";
import { PlatformApp } from "./PlatformApp";
import { TenantApp } from "./TenantApp";
import { HomeSusuPublicPage } from "../pages/HomeSusuPublicPage";
import { CustomerAccountApp } from "../customer/CustomerAccountApp";

export function RootApp() {
  const isTenantSubdomain =
    typeof window !== "undefined" && Boolean(parseTenantSubdomain(window.location.hostname));

  return (
    <Routes>
      <Route path="/" element={isTenantSubdomain ? <Navigate to="/login" replace /> : <LandingPage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/account/*" element={<CustomerAccountApp />} />
      <Route path="/m/hs/:token" element={<HomeSusuPublicPage />} />
      <Route
        path="/faq"
        element={isTenantSubdomain ? <Navigate to="/login" replace /> : <FaqPage />}
      />
      {MARKETING_PAGES.map((page) => (
        <Route
          key={page.path}
          path={page.path}
          element={
            isTenantSubdomain ? <Navigate to="/login" replace /> : <MarketingSolutionPage />
          }
        />
      ))}
      <Route
        path="/platform/*"
        element={
          <ProtectedRoute allowedRoles={["super_admin"]}>
            <PlatformApp />
          </ProtectedRoute>
        }
      />
      <Route
        path="/app/*"
        element={
          <ProtectedRoute forbiddenRoles={["super_admin"]}>
            <TenantApp />
          </ProtectedRoute>
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
