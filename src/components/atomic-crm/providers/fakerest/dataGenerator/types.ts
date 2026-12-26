import type {
  Company,
  Contact,
  ContactNote,
  Deal,
  DealNote,
  GoogleContact,
  GoogleContactGroup,
  Sale,
  Tag,
  Task,
} from "../../../types";
import type { ConfigurationContextValue } from "../../../root/ConfigurationContext";

export interface Db {
  companies: Company[];
  contacts: Contact[];
  contact_notes: ContactNote[];
  deals: Deal[];
  deal_notes: DealNote[];
  sales: Sale[];
  tags: Tag[];
  tasks: Task[];
  google_contacts?: GoogleContact[];
  google_contact_groups?: GoogleContactGroup[];
  configuration: Array<{ id: number; config: ConfigurationContextValue }>;
}
