import { registerRootComponent } from "expo";
import { installCrypto } from "./src/polyfills.ts";
import { App } from "./src/App.tsx";

installCrypto();
registerRootComponent(App);
