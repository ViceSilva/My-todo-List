import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Pressable, Text, View, useColorScheme } from "react-native";
import { StatusBar } from "expo-status-bar";
import * as SecureStore from "expo-secure-store";
import { Storage as KeyValue } from "expo-sqlite/kv-store";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import type { SocketLike } from "@todo/core";
import { ApiContext } from "./hooks.ts";
import { createSession, type SessionInfo, type TodoSession } from "./session.ts";
import { DEFAULT_SETTINGS, SettingsContext, readSettings, type Settings } from "./settings.ts";
import { openExpoDb } from "./expoDb.ts";
import { MobileStorage } from "./storage.ts";
import { DARK, LIGHT, ThemeContext, useTheme } from "./theme.ts";
import { Planner } from "./Planner.tsx";
import { SignIn } from "./SignIn.tsx";

// Session gate: sign-in screen or the signed-in planner.

/** The one server this build signs in to (same default as the desktop build). */
const SERVER_URL = process.env["EXPO_PUBLIC_SERVER_URL"] ?? "https://vice.rat00lis.com";
const SESSION_KEY = "todo.session";
const SETTINGS_KEY = "todo.settings";

const secrets = {
  get: () => SecureStore.getItemAsync(SESSION_KEY),
  set: (v: string) => SecureStore.setItemAsync(SESSION_KEY, v),
  clear: () => SecureStore.deleteItemAsync(SESSION_KEY),
};

/** React Native's WebSocket takes request headers as a third argument. */
const openSocket = (url: string, token: string) =>
  new (WebSocket as unknown as new (url: string, protocols: string | string[] | null, options: { headers: Record<string, string> }) => unknown)(url, null, {
    headers: { authorization: `Bearer ${token}` },
  }) as SocketLike;

export function App() {
  const [api, setApi] = useState<TodoSession | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    openExpoDb()
      .then((db) => MobileStorage.open(db))
      .then((storage) => createSession({ serverUrl: SERVER_URL, storage, secrets, openSocket, deviceName: "Android" }))
      .then(setApi, (err: unknown) => setFailed(err instanceof Error ? err.message : String(err)));
  }, []);

  const [settings, setSettings] = useState<Settings>(() => {
    try {
      return readSettings(JSON.parse(KeyValue.getItemSync(SETTINGS_KEY) ?? "{}"));
    } catch {
      return DEFAULT_SETTINGS;
    }
  });
  const latest = useRef(settings);
  const update = useCallback((patch: Partial<Settings>) => {
    latest.current = { ...latest.current, ...patch };
    setSettings(latest.current);
    KeyValue.setItemSync(SETTINGS_KEY, JSON.stringify(latest.current));
  }, []);
  const store = useMemo(() => ({ settings, update }), [settings, update]);

  // "system" follows the phone; light/dark force it.
  const system = useColorScheme();
  const dark = settings.theme === "system" ? system === "dark" : settings.theme === "dark";
  const theme = useMemo(() => ({ c: dark ? DARK : LIGHT, dark }), [dark]);

  return (
    <SafeAreaProvider>
      <ThemeContext.Provider value={theme}>
        <SettingsContext.Provider value={store}>
          <StatusBar style={dark ? "light" : "dark"} />
          <View style={{ flex: 1, backgroundColor: theme.c.bg }}>
            {failed ? <Text style={{ color: theme.c.danger, padding: 24 }}>Couldn't open the local database: {failed}</Text> : api && <Signed api={api} />}
          </View>
        </SettingsContext.Provider>
      </ThemeContext.Provider>
    </SafeAreaProvider>
  );
}

function Signed({ api }: { api: TodoSession }) {
  const [info, setInfo] = useState<SessionInfo>(() => api.info());
  /** The latest change the server refused (shown until dismissed). */
  const [notice, setNotice] = useState<string | null>(null);
  const refresh = useCallback(() => setInfo(api.info()), [api]);
  const { c } = useTheme();
  const insets = useSafeAreaInsets();

  useEffect(() => {
    const off = api.onEvent((e) => {
      if (e.kind === "signed-out") refresh();
      if (e.kind === "sync-rejected") setNotice(e.message);
    });
    // Catch up when the app returns to the foreground.
    const sub = AppState.addEventListener("change", (s) => s === "active" && api.focus());
    return () => (off(), sub.remove());
  }, [api, refresh]);

  return (
    <ApiContext.Provider value={api}>
      {notice && (
        <Pressable accessibilityRole="alert" onPress={() => setNotice(null)} style={{ paddingHorizontal: 20, paddingTop: insets.top + 8, paddingBottom: 10, backgroundColor: c.dangerBg }}>
          <Text style={{ color: c.danger, fontSize: 13 }}>{notice} (tap to dismiss)</Text>
        </Pressable>
      )}
      {info.signedIn ? (
        <Planner email={info.email} serverUrl={info.serverUrl} onSignOut={() => void api.signOut().then(refresh)} />
      ) : (
        <SignIn onSignedIn={refresh} />
      )}
    </ApiContext.Provider>
  );
}

