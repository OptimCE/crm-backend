import type { Member } from "../../modules/members/domain/member.models.js";
import { MemberType } from "../../modules/members/shared/member.types.js";

/**
 * A field of a member record that must be filled in for the member to be usable
 * by billing and by regulator filings.
 *
 * None of them is required to create a member: a missing one is a warning on the
 * record, never a refusal. These are the string values a client renders, so they
 * are part of the API contract: each one needs a label key in all four locale files.
 */
export type MemberMissingField = "name" | "iban" | "nrn" | "email" | "vat_number" | "manager" | "home_address" | "billing_address" | "sub_type_row";

/**
 * Which fields of `member` are missing: NULL, or an empty/whitespace string.
 *
 * **{@link memberIncompleteSql} below is the same rule in SQL**, used where rows
 * are counted or filtered without being loaded. The two must agree on what
 * "complete" means, or a manager is told three members are incomplete while each
 * of those members is told they are fine.
 * `me-member-completeness.functional.test.ts` pins the agreement.
 *
 *  - `phone_number` is optional by design and is NOT counted, nor is the manager
 *    of an individual (a guardian, when there is one). A company's manager is its
 *    legal representative, and is counted;
 *  - an absent sub-type row (`individual` / `company`) counts, because it is
 *    the state that makes `toMemberDTO` throw "Data inconsistency" — i.e. the
 *    member's own detail page 500s on exactly the record they need to fix.
 *
 * Reads only relations the caller loaded: the sub-type rows, the company's
 * manager and both addresses, all LEFT joined since each may be absent. A query
 * that did not join one of them would report it missing.
 */
export function memberMissingFields(member: Member): MemberMissingField[] {
  const missing: MemberMissingField[] = [];

  if (isBlank(member.name)) missing.push("name");
  if (isBlank(member.IBAN)) missing.push("iban");

  if (member.member_type === MemberType.INDIVIDUAL) {
    const individual = member.individual_details;
    if (!individual) {
      missing.push("sub_type_row");
    } else {
      if (isBlank(individual.NRN)) missing.push("nrn");
      if (isBlank(individual.email)) missing.push("email");
    }
  } else if (member.member_type === MemberType.COMPANY) {
    const company = member.company_details;
    if (!company) {
      missing.push("sub_type_row");
    } else {
      if (isBlank(company.vat_number)) missing.push("vat_number");
      if (!company.manager) missing.push("manager");
    }
  }

  if (isAddressBlank(member.home_address)) missing.push("home_address");
  if (isAddressBlank(member.billing_address)) missing.push("billing_address");

  return missing;
}

function isBlank(value: string | null | undefined): boolean {
  return (value ?? "").trim() === "";
}

/**
 * An address is incomplete when it is absent, or when any of street / postcode /
 * city is blank — the same three columns the SQL checks. `number` and
 * `supplement` are not counted: a rural address legitimately has no house number.
 */
function isAddressBlank(address: { street?: string | null; postcode?: string | null; city?: string | null } | null | undefined): boolean {
  if (!address) return true;
  return isBlank(address.street) || isBlank(address.postcode) || isBlank(address.city);
}

/**
 * The SQL twin of {@link memberMissingFields}: true when at least one field is missing.
 *
 * One text for its two uses, the community dashboard's `members_incomplete` and the
 * `incomplete` filter of the members lists, so that the tile and the list it opens
 * cannot disagree. Never NULL, so it can be negated.
 *
 * `~ '\S'` holds when the column has a character that is not white space, and is NULL —
 * which a WHERE treats as false — when the column is.
 *
 * @param member - Alias of the `member` table in the caller's query. Never user input.
 */
export function memberIncompleteSql(member: string): string {
  const address = (column: string): string => `
       OR NOT EXISTS (SELECT 1 FROM address inc_a
                       WHERE inc_a.id = ${member}.${column}
                         AND inc_a.street ~ '\\S' AND inc_a.postcode ~ '\\S' AND inc_a.city ~ '\\S')`;
  return `(
          COALESCE(${member}.name, '') !~ '\\S'
       OR COALESCE(${member}.iban, '') !~ '\\S'
       OR (${member}.member_type = ${MemberType.INDIVIDUAL}
           AND NOT EXISTS (SELECT 1 FROM individual inc_i
                            WHERE inc_i.id = ${member}.id AND inc_i.nrn ~ '\\S' AND inc_i.email ~ '\\S'))
       OR (${member}.member_type = ${MemberType.COMPANY}
           AND NOT EXISTS (SELECT 1 FROM company inc_c
                            WHERE inc_c.id = ${member}.id AND inc_c.vat_number ~ '\\S' AND inc_c.id_manager IS NOT NULL))${address("id_home_address")}${address("id_billing_address")}
        )`;
}
