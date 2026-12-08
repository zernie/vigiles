import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../index.css";
import { ReportPage } from "./ReportPage";

/** MPA entry for /report — one static HTML page, no router (see gen-check-pages.ts). */
const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <ReportPage />
    </StrictMode>,
  );
}
