import { useGetList, useLocaleState, useRecordContext } from "ra-core";

import { AsideSection } from "../misc/AsideSection";
import type { Contact, GoogleContact, GoogleContactGroup } from "../types";
import { getGoogleRows } from "./googlePerson";

const FIELD_NAMES: Record<string, string> = {
  first_name: "first name",
  last_name: "last name",
  title: "title",
  company_id: "company",
  background: "notes",
  linkedin_url: "LinkedIn",
  email_jsonb: "email addresses",
  phone_jsonb: "phone numbers",
  avatar: "photo",
};

/** The Google Contacts fields that have no place of their own in the CRM. */
export const GoogleDetails = () => {
  const contact = useRecordContext<Contact>();
  const [locale = "en"] = useLocaleState();
  const { data: records } = useGetList<GoogleContact>(
    "google_contacts",
    {
      filter: { "contact_id@eq": contact?.id },
      pagination: { page: 1, perPage: 10 },
      sort: { field: "id", order: "ASC" },
    },
    { enabled: contact != null },
  );
  const { data: groups } = useGetList<GoogleContactGroup>(
    "google_contact_groups",
    {
      filter: { "group_type@eq": "USER_CONTACT_GROUP" },
      pagination: { page: 1, perPage: 1000 },
      sort: { field: "id", order: "ASC" },
    },
    { enabled: !!records?.length },
  );

  if (!records?.length) return null;
  const groupNames = Object.fromEntries(
    (groups ?? []).map((group) => [group.resource_name, group.name]),
  );

  return (
    <AsideSection title="From Google Contacts">
      {records.map((record) => {
        const rows = getGoogleRows(record.person, groupNames, locale);
        return (
          <div key={record.id} className="flex flex-col gap-1">
            {rows.map(({ label, value, href }) => (
              <div key={`${label}|${value}`}>
                <span className="text-muted-foreground">{label}: </span>
                {href ? (
                  <a
                    className="underline hover:no-underline break-all"
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {value}
                  </a>
                ) : (
                  <span className="whitespace-pre-line">{value}</span>
                )}
              </div>
            ))}
            {rows.length === 0 && (
              <p className="text-muted-foreground">Nothing more in Google.</p>
            )}
            {record.kept_fields.length > 0 && (
              <p className="text-muted-foreground">
                Edited here, so different from Google:{" "}
                {record.kept_fields
                  .map((field) => FIELD_NAMES[field] ?? field)
                  .join(", ")}
              </p>
            )}
            {record.deleted_in_google_at && (
              <p className="text-destructive">
                This contact was deleted in Google.
              </p>
            )}
          </div>
        );
      })}
    </AsideSection>
  );
};
