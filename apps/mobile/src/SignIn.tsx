import { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MIN_PASSWORD_LENGTH } from "@todo/core";
import { useApi } from "./hooks.ts";
import { useTheme } from "./theme.ts";
import { Btn, ErrorText, Field, Input } from "./ui.tsx";

export function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const api = useApi();
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const [creating, setCreating] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setError(null);
    if (creating) {
      if (password.length < MIN_PASSWORD_LENGTH) return setError(`Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
      if (password !== confirm) return setError("The passwords don't match.");
    }
    setBusy(true);
    const result = creating ? await api.createAccount({ email, password, signupCode: code }) : await api.signIn(email, password);
    setBusy(false);
    if (result.ok) return onSignedIn();
    setError(result.error);
    setPassword("");
    setConfirm("");
  }

  function toggle() {
    setCreating(!creating);
    setError(null);
    setPassword("");
    setConfirm("");
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1, backgroundColor: c.bg }}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1, justifyContent: "center", padding: 20, paddingTop: insets.top + 20, paddingBottom: insets.bottom + 20 }}>
        <View style={{ gap: 14, padding: 24, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, borderRadius: 10 }}>
          <Text accessibilityRole="header" style={{ color: c.text, fontSize: 20, fontWeight: "600" }}>{creating ? "Create account" : "Sign in"}</Text>
          <Field label="Email">
            <Input value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="username" />
          </Field>
          <Field label="Password">
            <Input value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoComplete={creating ? "new-password" : "current-password"} />
          </Field>
          {creating && (
            <>
              <Field label="Confirm password">
                <Input value={confirm} onChangeText={setConfirm} secureTextEntry autoCapitalize="none" autoComplete="new-password" />
              </Field>
              <Field label="Sign-up code">
                <Input value={code} onChangeText={setCode} autoCapitalize="none" autoCorrect={false} />
              </Field>
            </>
          )}
          {error && <ErrorText>{error}</ErrorText>}
          <Btn label={creating ? "Create account" : "Sign in"} kind="primary" disabled={busy || !email.trim() || !password || (creating && !code)} onPress={() => void submit()} />
          <Btn label={creating ? "Have an account? Sign in" : "New here? Create an account"} kind="quiet" onPress={toggle} />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
