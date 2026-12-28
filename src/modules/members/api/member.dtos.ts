import { Expose, Transform, Type } from "class-transformer";
import { PaginationQuery, type Sort } from "../../../shared/dtos/query.dtos.js";
import { IsBoolean, IsEmail, IsEnum, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, ValidateIf, ValidateNested } from "class-validator";
import { AddressDTO, CreateAddressDTO, UpdateAddressDTO } from "../../../shared/address/address.dtos.js";
import { MEMBER_ERRORS } from "../shared/member.errors.js";
import { withError } from "../../../shared/errors/dtos.errors.validation.js";
import { MemberStatus, MemberType } from "../shared/member.types.js";
import { BlankToNull, Trimmed } from "../../../shared/member/blank.transform.js";
import type { MemberMissingField } from "../../../shared/member/completeness.js";

/**
 * DTO for querying members with pagination, filtering, and sorting.
 */
export class MemberPartialQuery extends PaginationQuery {
  /**
   * Filter by member name.
   */
  @Type(() => String)
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  name?: string;

  /**
   * Filter by member type (e.g., INDIVIDUAL, COMPANY).
   */
  @Type(() => Number)
  @IsEnum(MemberType, withError(MEMBER_ERRORS.VALIDATION.WRONG_TYPE.MEMBER_TYPE))
  @IsOptional()
  member_type?: MemberType;

  /**
   * Filter by member status (e.g., ACTIVE, INACTIVE).
   */
  @Type(() => Number)
  @IsEnum(MemberStatus, withError(MEMBER_ERRORS.VALIDATION.WRONG_TYPE.MEMBER_STATUS))
  @IsOptional()
  status?: MemberStatus;

  /**
   * Only the members whose record is incomplete (true), or only the complete ones (false).
   * "Incomplete" is the rule behind `missing_fields` and the dashboard's `members.incomplete`.
   * `true` or `false`; anything else is refused (422).
   */
  // Not `@Type(() => Boolean)`, which reads the query string "false" as true. Any other value goes
  // through as it is, for `@IsBoolean` to refuse: read as false, `?incomplete=1` listed the
  // complete records, the opposite of what it asks for.
  @Expose()
  @Transform(({ value }) => (value === "true" ? true : value === "false" ? false : value === "" ? undefined : value))
  @IsBoolean(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.BOOLEAN))
  @IsOptional()
  incomplete?: boolean;

  /**
   * Sort by name (ASC or DESC).
   */
  @IsIn(["ASC", "DESC"], withError(MEMBER_ERRORS.GENERIC_VALIDATION.SORT))
  @IsOptional()
  sort_name?: Sort;
}

export class MemberLinkQueryDTO {
  /**
   * Whose link to look for. Without it, any account linked or invited to the member, the guardian of
   * an individual aside: a member whose record has no email may still have one, if they encoded
   * themself.
   */
  @Type(() => String)
  @BlankToNull()
  @IsEmail({}, withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.EMAIL))
  @IsOptional()
  email?: string | null;
}

/**
 * Partial DTO representing a member (summary view).
 */
export class MembersPartialDTO {
  /**
   * Unique ID of the member.
   * @example: 1
   */
  @Expose()
  id!: number;
  /**
   * Name of the member.
   */
  @Expose()
  name!: string;
  /**
   * Type of the member (Individual or Company).
   */
  @Expose()
  member_type!: MemberType;
  /**
   * Status of the member.
   */
  @Expose()
  status!: MemberStatus;

  /**
   * Which fields of this member record are still missing, e.g. `["iban"]`.
   *
   * None of them is required to create a member; they are what billing and the regulator filings
   * need. The per-record twin of the community dashboard's `members.incomplete` count. A list of
   * names and not a boolean, because "1 record incomplete" does not say which field to fill in.
   * Empty means the record is complete.
   *
   * `sub_type_row` is the one value that does not name a form field: the `individual` / `company`
   * row is missing entirely, which is also what makes the detail endpoint fail. A client must not
   * offer an edit link for it.
   *
   * **Optional, and `undefined` does not mean "complete".** It means "not evaluated": completeness
   * is only answerable when the sub-type row and both addresses are loaded, which the members
   * lists and details do and the queries that embed a member as a meter's `holder` do not. A
   * client must render nothing rather than a clean bill of health.
   */
  @Expose()
  missing_fields?: MemberMissingField[];
}

/**
 * Full DTO representing a member, including address definitions.
 * A field nobody has filled in yet is `null`.
 */
export class MemberDTO extends MembersPartialDTO {
  /**
   * IBAN of the member.
   */
  @Expose()
  iban!: string | null;
  /**
   * Home address of the member.
   */
  @Expose()
  home_address!: AddressDTO | null;
  /**
   * Billing address of the member.
   */
  @Expose()
  billing_address!: AddressDTO | null;
  /**
   * Linked user email, if associated with a user account.
   */
  @Expose()
  user_link_email?: string;
}
/**
 * DTO representing a manager associated with a member.
 */
export class ManagerDTO {
  /**
   * Unique ID of the manager.
   */
  @Expose()
  id!: number;
  /**
   * National Registry Number of the manager.
   */
  @Expose()
  NRN!: string;
  /**
   * First name of the manager.
   */
  @Expose()
  name!: string;
  /**
   * Surname of the manager.
   */
  @Expose()
  surname!: string;
  /**
   * Email address of the manager.
   */
  @Expose()
  email!: string;
  /**
   * Phone number of the manager.
   */
  @Expose()
  phone_number?: string | null;
}
/**
 * DTO for the manager of a member: given whole (the phone number aside) or not at all.
 */
export class CreateManagerDTO {
  /**
   * National Registry Number of the manager.
   */
  @Expose()
  @Trimmed()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY))
  NRN!: string;
  /**
   * First name of the manager.
   */
  @Expose()
  @Trimmed()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY))
  name!: string;
  /**
   * Surname of the manager.
   */
  @Expose()
  @Trimmed()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY))
  surname!: string;
  /**
   * Email address of the manager. An invitation may be sent to it as it is.
   */
  @Expose()
  @Trimmed()
  @IsEmail({}, withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.EMAIL))
  @IsNotEmpty(withError(MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY))
  email!: string;
  /**
   * Phone number of the manager.
   */
  @Expose()
  @BlankToNull()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  phone_number?: string | null;
}

/**
 * DTO for editing the manager of a member, or giving them one.
 *
 * Only the types are checked here. The result, merged into the manager the member has, must pass
 * {@link CreateManagerDTO}, which the service checks on what changes: a manager stored before a
 * rule existed stays editable.
 */
export class UpdateManagerDTO {
  @Expose()
  @BlankToNull()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  NRN?: string | null;

  @Expose()
  @BlankToNull()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  name?: string | null;

  @Expose()
  @BlankToNull()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  surname?: string | null;

  @Expose()
  @BlankToNull()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  email?: string | null;

  /** A blank one clears it. */
  @Expose()
  @BlankToNull()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  phone_number?: string | null;
}

/**
 * Data Transfer Object for individual members
 * Extends MembersDTO with individual-specific information
 */
/**
 * Data Transfer Object for individual members
 * Extends MembersDTO with individual-specific information
 */
export class IndividualDTO extends MemberDTO {
  /**
   * National Registry Number.
   */
  @Expose()
  NRN!: string | null;
  /**
   * First name.
   */
  @Expose()
  first_name!: string;
  /**
   * Contact email.
   */
  @Expose()
  email!: string | null;
  /**
   * Phone number.
   */
  @Expose()
  phone_number!: string | null;
  /**
   * Whether the social rate applies.
   */
  @Expose()
  social_rate!: boolean;
  /**
   * Optional manager (e.g., if under guardianship).
   */
  @Expose()
  manager?: ManagerDTO;
}

/**
 * Data Transfer Object for legal entity members
 * Extends MembersDTO with legal entity-specific information
 */
/**
 * Data Transfer Object for legal entity members
 * Extends MembersDTO with legal entity-specific information
 */
export class CompanyDTO extends MemberDTO {
  /**
   * VAT number of the company.
   */
  @Expose()
  vat_number!: string | null;
  /**
   * Manager or contact person for the company. Absent until one is encoded.
   */
  @Expose()
  manager?: ManagerDTO;
}
/**
 * DTO for creating a new member.
 * Contains common fields and type-specific fields (Individual vs Company).
 * Uses conditional validation based on `member_type`.
 *
 * Only the core is required: type, name, status and, for an individual, the first name. Everything
 * else can be completed later and is reported in `missing_fields` until then. A blank string means
 * "not given" and is stored as NULL; an address and a manager are given whole or not at all.
 */
export class CreateMemberDTO {
  // ========================================================================
  // COMMON FIELDS (Applies to everyone)
  // ========================================================================
  /**
   * Name of the member (Full name or Company name).
   */
  @Expose()
  @Type(() => String)
  @Trimmed()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY))
  name!: string;

  /**
   * Type of the member (1: INDIVIDUAL, 2: COMPANY).
   */
  @Expose()
  @Type(() => Number)
  @IsEnum(MemberType, withError(MEMBER_ERRORS.VALIDATION.WRONG_TYPE.MEMBER_TYPE))
  @IsNotEmpty(withError(MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY))
  member_type!: MemberType;

  /**
   * Status of the member.
   */
  @Expose()
  @Type(() => Number)
  @IsEnum(MemberStatus, withError(MEMBER_ERRORS.VALIDATION.WRONG_TYPE.MEMBER_STATUS))
  @IsNotEmpty(withError(MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY))
  status!: MemberStatus;

  /**
   * IBAN of the member.
   */
  @Expose()
  @Type(() => String)
  @BlankToNull()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  iban?: string | null;

  /**
   * Home address details.
   */
  @Expose()
  @ValidateNested()
  @Type(() => CreateAddressDTO)
  @IsOptional()
  home_address?: CreateAddressDTO | null;

  /**
   * Billing address details.
   */
  @Expose()
  @ValidateNested()
  @Type(() => CreateAddressDTO)
  @IsOptional()
  billing_address?: CreateAddressDTO | null;

  // ========================================================================
  // INDIVIDUAL SPECIFIC FIELDS (Validate only if INDIVIDUAL)
  // ========================================================================
  /**
   * First name (Individual only).
   */
  @Expose()
  @Trimmed()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY))
  @ValidateIf((o) => o.member_type === MemberType.INDIVIDUAL)
  first_name!: string;

  /**
   * National Registry Number (Individual only).
   */
  @Expose()
  @BlankToNull()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  @ValidateIf((o) => o.member_type === MemberType.INDIVIDUAL)
  NRN?: string | null; // National Registry Number

  /**
   * Contact email (Individual only).
   */
  @Expose()
  @BlankToNull()
  @IsEmail({}, withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.EMAIL))
  @IsOptional()
  @ValidateIf((o) => o.member_type === MemberType.INDIVIDUAL)
  email?: string | null;

  /**
   * Phone number (Individual only).
   */
  @Expose()
  @BlankToNull()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  @ValidateIf((o) => o.member_type === MemberType.INDIVIDUAL)
  phone_number?: string | null;

  /**
   * Social rate eligibility (Individual only). False when not given.
   */
  @Expose()
  @Type(() => Boolean)
  @IsBoolean(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.BOOLEAN))
  @IsOptional()
  @ValidateIf((o) => o.member_type === MemberType.INDIVIDUAL)
  social_rate?: boolean | null;

  // ========================================================================
  // COMPANY SPECIFIC FIELDS (Validate only if COMPANY)
  // ========================================================================
  /**
   * VAT number (Company only).
   */
  @Expose()
  @BlankToNull()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  @ValidateIf((o) => o.member_type === MemberType.COMPANY)
  vat_number?: string | null;

  // ========================================================================
  // SHARED RELATIONS (But with different rules)
  // ========================================================================

  /**
   * Optional Manager (the legal representative of a company, or the guardian of an individual).
   */
  @Expose()
  @ValidateNested()
  @Type(() => CreateManagerDTO)
  @IsOptional()
  manager?: CreateManagerDTO | null;
}

/**
 * DTO for updating an existing member.
 * A field left out is unchanged. An optional one sent null (or blank) is cleared; an address or a
 * manager sent null is detached. The core (name, status, an individual's first name) cannot be.
 */
export class UpdateMemberDTO {
  // We include ID mostly for reference if you pass it in body,
  // but usually, the ID comes from the URL (e.g., PUT /members/:id).
  /**
   * ID of the member to update.
   */
  @Expose()
  @IsInt(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsNotEmpty(withError(MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY))
  id!: number;

  // ========================================================================
  // COMMON FIELDS (All Optional now)
  // ========================================================================
  /**
   * New name.
   */
  @Expose()
  @Type(() => String)
  @Trimmed()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY))
  @ValidateIf((o) => o.name !== undefined)
  name?: string;

  // We removed member_type. Changing generic structure usually requires a migration, not a simple update.

  /**
   * New status.
   */
  @Expose()
  @Type(() => Number)
  @IsEnum(MemberStatus, withError(MEMBER_ERRORS.VALIDATION.WRONG_TYPE.MEMBER_STATUS))
  @IsNotEmpty(withError(MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY))
  @ValidateIf((o) => o.status !== undefined)
  status?: MemberStatus;

  /**
   * New IBAN.
   */
  @Expose()
  @Type(() => String)
  @BlankToNull()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  iban?: string | null;

  /**
   * New home address details. Merged into the current address; a member that has none needs a
   * whole one (street, number, postcode, city).
   */
  @Expose()
  @Type(() => UpdateAddressDTO)
  @ValidateNested()
  @IsOptional()
  home_address?: UpdateAddressDTO | null;

  /**
   * New billing address details. Same rule as the home address.
   */
  @Expose()
  @Type(() => UpdateAddressDTO)
  @ValidateNested()
  @IsOptional()
  billing_address?: UpdateAddressDTO | null;

  // ========================================================================
  // INDIVIDUAL SPECIFIC FIELDS
  // Logic: If the client sends 'first_name', we validate it.
  // The Service layer is responsible for ensuring we don't save 'first_name' to a Company.
  // ========================================================================
  /**
   * Update first name. Refused blank by the service for an individual, and ignored for a company:
   * the member's type is not part of the request.
   */
  @Expose()
  @BlankToNull()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  first_name?: string | null;

  /**
   * Update NRN.
   */
  @Expose()
  @BlankToNull()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  NRN?: string | null;

  /**
   * Update email.
   */
  @Expose()
  @BlankToNull()
  @IsEmail({}, withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.EMAIL))
  @IsOptional()
  email?: string | null;

  /**
   * Update phone number.
   */
  @Expose()
  @BlankToNull()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  phone_number?: string | null;

  /**
   * Update social rate. Null is false, as on creation.
   */
  @Expose()
  @Type(() => Boolean)
  @IsBoolean(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.BOOLEAN))
  @IsOptional()
  social_rate?: boolean | null;

  // ========================================================================
  // COMPANY SPECIFIC FIELDS
  // ========================================================================
  /**
   * Update VAT number.
   */
  @Expose()
  @BlankToNull()
  @IsString(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  vat_number?: string | null;

  // ========================================================================
  // RELATIONS
  // ========================================================================
  /**
   * Update the manager, or create it when the member has none.
   */
  @Expose()
  @ValidateNested()
  @Type(() => UpdateManagerDTO)
  @IsOptional()
  manager?: UpdateManagerDTO | null;
}

/**
 * DTO for patching member status only.
 */
export class PatchMemberStatusDTO {
  /**
   * ID of the member.
   */
  @Expose()
  @IsInt(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsNotEmpty(withError(MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY))
  id_member!: number;

  /**
   * New status.
   */
  @Expose()
  @IsEnum(MemberStatus, withError(MEMBER_ERRORS.VALIDATION.WRONG_TYPE.MEMBER_STATUS))
  @IsNotEmpty(withError(MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY))
  status!: MemberStatus;
}

/**
 * DTO for inviting a user to link to a member account.
 */
export class PatchMemberInviteUserDTO {
  /**
   * ID of the member.
   */
  @Expose()
  @IsInt(withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsNotEmpty(withError(MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY))
  id_member!: number;
  /**
   * Email of the user to invite. Defaults to the email on the member's own record: the
   * individual's, or the company's manager's.
   */
  @Expose()
  @BlankToNull()
  @IsEmail({}, withError(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.EMAIL))
  @IsOptional()
  user_email?: string | null;
}

/**
 * DTO representing the link status between a member and a user account.
 */
export class MemberLinkDTO {
  /**
   * Email of the linked user (or invited email).
   */
  @Expose()
  user_email?: string;
  /**
   * User ID if linked.
   */
  @Expose()
  user_id?: number;
  /**
   * Status of the link (ACTIVE, PENDING, INACTIVE).
   */
  @Expose()
  status?: MemberStatus;

  /**
   * Id either of the member link or of the member invitation
   */
  @Expose()
  id?: number;
}
