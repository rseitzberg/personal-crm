import { address, name, random } from "faker/locale/en_US";

import type { GoogleContact, GoogleContactGroup } from "../../../types";
import type { Db } from "./types";
import { weightedBoolean } from "./utils";

export const googleContactGroups: GoogleContactGroup[] = [
  "Family",
  "Friends",
  "Neighbors",
].map((label, id) => ({
  id,
  name: label,
  resource_name: `contactGroups/${label.toLowerCase()}`,
  group_type: "USER_CONTACT_GROUP",
}));

/** Made-up Google Contacts records for most of the demo contacts. */
export const generateGoogleContacts = (db: Db): GoogleContact[] =>
  db.contacts
    .filter(() => weightedBoolean(80))
    .map((contact, id) => ({
      id,
      contact_id: contact.id,
      resource_name: `people/demo${contact.id}`,
      kept_fields: weightedBoolean(10) ? ["title"] : [],
      deleted_in_google_at: null,
      person: {
        birthdays: [
          {
            date: {
              month: random.number({ min: 1, max: 12 }),
              day: random.number({ min: 1, max: 28 }),
            },
          },
        ],
        addresses: [
          {
            type: "home",
            formattedValue: `${address.streetAddress()}\n${address.city()}, ${address.stateAbbr()}`,
          },
        ],
        relations: weightedBoolean(30)
          ? [{ type: "partner", person: name.firstName() }]
          : [],
        memberships: [
          {
            contactGroupMembership: {
              contactGroupResourceName:
                random.arrayElement(googleContactGroups).resource_name,
            },
          },
        ],
      },
    }));
