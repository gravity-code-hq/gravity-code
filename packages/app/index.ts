// Configure Zod before any other module evaluates. Keep this the first import.
// oxlint-disable-next-line import/no-unassigned-import -- Configures Zod on import.
import "./src/polyfills/install-early";

// Polyfill crypto.randomUUID for React Native before any other imports
import { polyfillCrypto } from "./src/polyfills/crypto";
polyfillCrypto();

// Polyfill screen.orientation for WebKitGTK desktop runtimes that lack the API.
import { polyfillScreenOrientation } from "./src/polyfills/screen-orientation";
polyfillScreenOrientation();

// Configure Unistyles before Expo Router pulls in any components using StyleSheet.
import "./src/styles/unistyles";
// oxlint-disable-next-line import/no-unassigned-import -- Preserve Expo's entry side effects.
import "@expo/metro-runtime";
// oxlint-disable-next-line import/no-unassigned-import -- Preserve Expo's entry side effects.
import "expo-router/build/fast-refresh";
import { renderRootComponent } from "expo-router/build/renderRootComponent";
import { RootApp } from "./src/root-app";
import { hydrateLastWorkspaceSelection } from "./src/stores/navigation-active-workspace-store";

// Startup routing waits for the remembered workspace; start reading it before the first render.
void hydrateLastWorkspaceSelection();
renderRootComponent(RootApp);
