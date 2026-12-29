import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../../styles/portalSurface.css";
import { AuthPageApp } from "./authPageApp";

const rootElement = document.getElementById("sincroAuthRoot");
if (rootElement) {
    createRoot(rootElement).render(
        <StrictMode>
            <AuthPageApp />
        </StrictMode>,
    );
}
