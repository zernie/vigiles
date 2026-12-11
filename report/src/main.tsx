import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { Report, SAMPLE, type AuditReport } from "@testbud/report-view";

// The CLI replaces the placeholder string in index.html with the AuditReport
// object; until then (dev, or an unfilled template) fall back to the sample.
const injected = (window as unknown as { __TESTBUD_DATA__?: unknown })
  .__TESTBUD_DATA__;
const data: AuditReport =
  injected && typeof injected === "object" ? (injected as AuditReport) : SAMPLE;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Report data={data} />
  </StrictMode>,
);
