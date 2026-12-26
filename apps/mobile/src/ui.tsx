import { useState, type ReactNode } from "react";
import {
  KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
  type StyleProp, type TextInputProps, type ViewStyle,
} from "react-native";
import { DateTimePickerAndroid } from "@react-native-community/datetimepicker";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { RADIUS, useTheme } from "./theme.ts";

// Small building blocks in the desktop's quiet style: flat buttons, hairline borders, one red accent.

type Kind = "default" | "primary" | "quiet" | "danger";

export function Btn({ label, onPress, kind = "default", disabled, style, accessibilityLabel }: {
  label: string; onPress: () => void; kind?: Kind; disabled?: boolean; style?: StyleProp<ViewStyle>; accessibilityLabel?: string;
}) {
  const { c } = useTheme();
  const bg = kind === "primary" ? c.accent : "transparent";
  const border = kind === "primary" ? c.accent : kind === "default" ? c.fieldBorder : "transparent";
  const color = kind === "primary" ? c.accentText : kind === "danger" ? c.danger : kind === "quiet" ? c.muted : c.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      disabled={disabled}
      onPress={onPress}
      android_ripple={{ color: c.press }}
      style={[{ minHeight: 40, paddingHorizontal: 14, justifyContent: "center", borderRadius: RADIUS, borderWidth: 1, backgroundColor: bg, borderColor: border, opacity: disabled ? 0.45 : 1 }, style]}
    >
      <Text style={{ color, fontSize: 14, fontWeight: kind === "primary" ? "600" : "400", textAlign: "center" }}>{label}</Text>
    </Pressable>
  );
}

export function Field({ label, children, flex }: { label: string; children: ReactNode; flex?: boolean }) {
  const { c } = useTheme();
  return (
    <View style={{ gap: 5, flex: flex ? 1 : undefined, minWidth: 0 }}>
      <Text style={{ color: c.muted, fontSize: 12 }}>{label}</Text>
      {children}
    </View>
  );
}

export function Input(props: TextInputProps) {
  const { c } = useTheme();
  return (
    <TextInput
      placeholderTextColor={c.muted}
      {...props}
      style={[{ minHeight: 42, paddingHorizontal: 10, paddingVertical: 8, borderWidth: 1, borderColor: c.fieldBorder, borderRadius: RADIUS, backgroundColor: c.field, color: c.text, fontSize: 15 }, props.editable === false && { color: c.muted, backgroundColor: c.bg }, props.style]}
    />
  );
}

export const Row = ({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) => (
  <View style={[{ flexDirection: "row", gap: 12, alignItems: "center" }, style]}>{children}</View>
);

export const Hint = ({ children }: { children: ReactNode }) => {
  const { c } = useTheme();
  return <Text style={{ color: c.muted, fontSize: 12 }}>{children}</Text>;
};

export const ErrorText = ({ children }: { children: ReactNode }) => {
  const { c } = useTheme();
  return <Text accessibilityRole="alert" style={{ color: c.danger, fontSize: 14 }}>{children}</Text>;
};

/** A bottom sheet: scrim, card, scrolling body. Back button and scrim tap close it. */
export function Sheet({ title, onClose, children, nested }: { title?: string; onClose: () => void; children: ReactNode; nested?: boolean }) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <Pressable accessibilityLabel="Close" style={[StyleSheet.absoluteFill, { backgroundColor: c.scrim }]} onPress={onClose} />
        <View pointerEvents="box-none" style={{ flex: 1, justifyContent: "flex-end" }}>
          <View style={{ maxHeight: "92%", backgroundColor: c.surface, borderTopLeftRadius: 14, borderTopRightRadius: 14, borderWidth: 1, borderColor: c.border, paddingBottom: insets.bottom, marginTop: nested ? 24 : 0 }}>
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, gap: 14 }}>
              {title && <Text accessibilityRole="header" style={{ color: c.text, fontSize: 18, fontWeight: "600" }}>{title}</Text>}
              {children}
            </ScrollView>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export type Option<T extends string | number> = { value: T; label: string };

/** A dropdown: a bordered field that opens a list of options. */
export function Select<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: Option<T>[]; onChange: (v: T) => void }) {
  const { c } = useTheme();
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value);
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={() => setOpen(true)} style={{ minHeight: 42, paddingHorizontal: 10, flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderWidth: 1, borderColor: c.fieldBorder, borderRadius: RADIUS, backgroundColor: c.field }}>
        <Text style={{ color: c.text, fontSize: 15, flexShrink: 1 }} numberOfLines={1}>{current?.label ?? ""}</Text>
        <Text style={{ color: c.muted }}>▾</Text>
      </Pressable>
      {open && (
        <Sheet title={label} onClose={() => setOpen(false)} nested>
          {options.map((o) => (
            <Pressable key={String(o.value)} accessibilityRole="button" onPress={() => (onChange(o.value), setOpen(false))} style={{ paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: c.line }}>
              <Text style={{ color: o.value === value ? c.accent : c.text, fontSize: 16, fontWeight: o.value === value ? "600" : "400" }}>{o.label}</Text>
            </Pressable>
          ))}
        </Sheet>
      )}
    </>
  );
}

const pad = (n: number) => String(n).padStart(2, "0");
const dateOf = (s: string) => new Date(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
const isoOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function PickerButton({ label, text, onPress, onClear, empty = "None" }: { label: string; text: string; onPress: () => void; onClear?: (() => void) | undefined; empty?: string }) {
  const { c } = useTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", minHeight: 42, borderWidth: 1, borderColor: c.fieldBorder, borderRadius: RADIUS, backgroundColor: c.field }}>
      <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={{ flex: 1, paddingHorizontal: 10, minHeight: 42, justifyContent: "center" }}>
        <Text style={{ color: text ? c.text : c.muted, fontSize: 15 }}>{text || empty}</Text>
      </Pressable>
      {onClear && text ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`Clear ${label}`} onPress={onClear} style={{ paddingHorizontal: 12, minHeight: 42, justifyContent: "center" }}>
          <Text style={{ color: c.muted, fontSize: 16 }}>✕</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** `YYYY-MM-DD` picker (the system dialog). */
export function DateField({ label, value, onChange, min, max, empty, clearable }: { label: string; value: string; onChange: (v: string) => void; min?: string; max?: string; empty?: string; clearable?: boolean }) {
  const open = () =>
    DateTimePickerAndroid.open({
      value: value ? dateOf(value) : new Date(),
      mode: "date",
      ...(min ? { minimumDate: dateOf(min) } : {}),
      ...(max ? { maximumDate: dateOf(max) } : {}),
      onValueChange: (_e, d) => onChange(isoOf(d)),
    });
  return <PickerButton label={label} text={value} onPress={open} empty={empty} onClear={clearable ? () => onChange("") : undefined} />;
}

/** `HH:MM` picker, clearable. */
export function TimeField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const open = () => {
    const d = new Date();
    if (value) d.setHours(Number(value.slice(0, 2)), Number(value.slice(3, 5)), 0, 0);
    DateTimePickerAndroid.open({ value: d, mode: "time", is24Hour: true, onValueChange: (_e, t) => onChange(`${pad(t.getHours())}:${pad(t.getMinutes())}`) });
  };
  return <PickerButton label={label} text={value} onPress={open} onClear={() => onChange("")} />;
}
