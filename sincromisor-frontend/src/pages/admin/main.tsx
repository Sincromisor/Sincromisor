import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../../styles/portalSurface.css";
import "./styles.css";
import { AdminPageApp } from "./adminPageApp";

const rootElement = document.getElementById("sincroAdminRoot");
if (rootElement) {
    createRoot(rootElement).render(
        <StrictMode>
            <AdminPageApp />
        </StrictMode>,
    );
}
