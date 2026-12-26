// Turns the parts of a Google record that the CRM has no field for into rows
// to show. Unknown fields are ignored here, but stay in the saved record.

type Item = Record<string, any>;
export type GoogleRow = { label: string; value: string; href?: string };

const list = (person: Record<string, unknown>, field: string): Item[] =>
  Array.isArray(person[field]) ? (person[field] as Item[]) : [];

const capitalize = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

const labelOf = (item: Item, fallback: string) =>
  capitalize(item.formattedType ?? item.type ?? fallback);

export const formatGoogleDate = (
  date: { year?: number; month?: number; day?: number } | undefined,
  locale: string,
): string => {
  if (!date) return "";
  const { year, month, day } = date;
  if (!month) return year ? String(year) : "";
  // 2000 is a leap year, so February 29 without a year stays valid.
  return new Date(
    Date.UTC(year || 2000, month - 1, day || 1),
  ).toLocaleDateString(locale, {
    timeZone: "UTC",
    month: "long",
    ...(day ? { day: "numeric" } : {}),
    ...(year ? { year: "numeric" } : {}),
  });
};

const isWebAddress = (value: string) => /^https?:\/\//i.test(value);

export const getGoogleRows = (
  person: Record<string, unknown>,
  groupNames: Record<string, string>,
  locale: string,
): GoogleRow[] => {
  const labels = list(person, "memberships")
    .map((m) => groupNames[m.contactGroupMembership?.contactGroupResourceName])
    .filter(Boolean);

  const rows: GoogleRow[] = [
    ...list(person, "nicknames").map((item) => ({
      label: "Nickname",
      value: item.value,
    })),
    ...list(person, "birthdays").map((item) => ({
      label: "Birthday",
      value: formatGoogleDate(item.date, locale) || item.text,
    })),
    ...list(person, "events").map((item) => ({
      label: labelOf(item, "Event"),
      value: formatGoogleDate(item.date, locale),
    })),
    ...list(person, "addresses").map((item) => ({
      label: `${labelOf(item, "Other")} address`,
      value: item.formattedValue,
    })),
    ...list(person, "relations").map((item) => ({
      label: labelOf(item, "Related person"),
      value: item.person,
    })),
    ...list(person, "urls").map((item) => ({
      label: labelOf(item, "Website"),
      value: item.value,
      href: isWebAddress(item.value ?? "") ? item.value : undefined,
    })),
    ...list(person, "imClients").map((item) => ({
      label: item.formattedProtocol ?? "Chat",
      value: item.username,
    })),
    ...list(person, "sipAddresses").map((item) => ({
      label: "Internet call",
      value: item.value,
    })),
    ...["occupations", "interests", "skills"].flatMap((field) =>
      list(person, field).map((item) => ({
        label: capitalize(field.slice(0, -1)),
        value: item.value,
      })),
    ),
    ...list(person, "userDefined").map((item) => ({
      label: item.key,
      value: item.value,
    })),
    { label: "Labels", value: labels.join(", ") },
  ];

  const seen = new Set<string>();
  return rows.filter(({ label, value }) => {
    const key = `${label}|${value}`;
    if (!value || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};
