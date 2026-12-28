import { inject, injectable } from "inversify";
import type { IMemberService } from "../domain/i-member.service.js";
import type { IMemberRepository } from "../domain/i-member.repository.js";
import { AppDataSource } from "../../../shared/database/database.connector.js";
import {
  CompanyDTO,
  CreateManagerDTO,
  CreateMemberDTO,
  IndividualDTO,
  MemberLinkDTO,
  MemberLinkQueryDTO,
  MemberPartialQuery,
  MembersPartialDTO,
  PatchMemberInviteUserDTO,
  PatchMemberStatusDTO,
  UpdateManagerDTO,
  UpdateMemberDTO,
} from "../api/member.dtos.js";
import { Pagination } from "../../../shared/dtos/ApiResponses.js";
import { Transactional } from "../../../shared/transactional/transaction.uow.js";
import { DeleteResult, type QueryRunner } from "typeorm";
import { isEmail } from "class-validator";
import { Company, Individual, Manager, Member } from "../domain/member.models.js";
import logger from "../../../shared/monitor/logger.js";
import { AppError } from "../../../shared/middlewares/error.middleware.js";
import type { IAddressRepository } from "../../../shared/address/i-address.repository.js";
import type { Address } from "../../../shared/address/address.models.js";
import type { CreateAddressDTO, UpdateAddressDTO } from "../../../shared/address/address.dtos.js";
import { toMemberDTO, toMemberPartialWithCompletenessDTO } from "../shared/to_dto.js";
import { UserMemberInvitation } from "../../invitations/domain/invitation.models.js";
import type { IAuthContextRepository } from "../../../shared/context/i-authcontext.repository.js";
import { MEMBER_ERRORS } from "../shared/member.errors.js";
import { MemberStatus, MemberType } from "../shared/member.types.js";
import { isAppErrorLike } from "../../../shared/errors/isAppError.js";
import type { IAuditLogService } from "../../audit_log/domain/i-audit-log.service.js";
import { AUDIT_ACTIONS } from "../../audit_log/domain/audit-log.actions.js";
import type { INotificationService } from "../../notifications/domain/i-notification.service.js";
import { NOTIFICATION_TYPES } from "../../notifications/domain/notification.taxonomy.js";
import { NotificationCategory, NotificationChannel } from "../../notifications/shared/notification.types.js";
import type { IMeterRepository } from "../../meters/domain/i-meter.repository.js";
import type { IOutboxWriter } from "../../../shared/outbox/i-outbox.writer.js";
import { memberEvent } from "../shared/member-events.js";
import { validateChanges } from "../shared/validate-changes.js";
import { LocalError } from "../../../shared/errors/errors.js";

/** Whether a stored field holds something an update can clear. `false` is the social rate's nothing. */
function holdsSomething(stored: unknown): boolean {
  return stored !== undefined && stored !== null && stored !== false && stored !== "";
}

/**
 * The fields an update changes, as the audit log and the member's notification name them.
 *
 * A field sent with a value is listed, as it always was. One sent empty is listed only when there was
 * something to clear. Call it before the writes: it reads the member as it is stored.
 */
function changedFields(update: UpdateMemberDTO, member: Member): string[] {
  const individual = member.individual_details;
  const company = member.company_details;
  const fields: [name: string, sent: unknown, stored: unknown][] = [
    ["name", update.name, member.name],
    ["status", update.status, member.status],
    ["iban", update.iban, member.IBAN],
    ["home_address", update.home_address, member.home_address],
    ["billing_address", update.billing_address, member.billing_address],
    ["first_name", update.first_name, individual?.first_name],
    ["email", update.email, individual?.email],
    ["phone_number", update.phone_number, individual?.phone_number],
    ["social_rate", update.social_rate, individual?.social_rate],
    ["nrn", update.NRN, individual?.NRN],
    ["vat_number", update.vat_number, company?.vat_number],
    ["manager", update.manager, (individual ?? company)?.manager],
  ];
  return fields.filter(([, sent, stored]) => sent !== undefined && (sent !== null || holdsSomething(stored))).map(([name]) => name);
}

/**
 * Service implementation for managing members.
 * Handles creation, update, deletion, and retrieval of members (Individuals/Companies)
 * and their address/user linkages.
 */
@injectable()
export class MemberService implements IMemberService {
  constructor(
    @inject("MemberRepository") private member_repository: IMemberRepository,
    @inject("AddressRepository") private address_repository: IAddressRepository,
    @inject("AuthContext") private authContext: IAuthContextRepository,
    @inject("AppDataSource") private readonly dataSource: typeof AppDataSource,
    @inject("AuditLogService") private auditLogService: IAuditLogService,
    @inject("NotificationService") private notificationService: INotificationService,
    @inject("MeterRepository") private meter_repository: IMeterRepository,
    @inject("OutboxWriter") private readonly outbox: IOutboxWriter,
  ) {}

  /**
   * Records a member entering or leaving the community, on the caller's transaction. The community
   * is resolved only when there is something to record.
   */
  private async recordMemberStatus(
    id_community: number | null,
    id_member: number,
    before: MemberStatus | null,
    after: MemberStatus | null,
    member_type: number | null,
    query_runner?: QueryRunner,
  ): Promise<void> {
    if (memberEvent(0, id_member, before, after, member_type) === null) {
      return;
    }
    const community = id_community ?? (await this.authContext.getInternalCommunityId(query_runner));
    const event = memberEvent(community, id_member, before, after, member_type);
    if (event) {
      await this.outbox.append(event, query_runner);
    }
  }

  /**
   * Internal shared logic to add a member.
   * Handles address creation and polymorphic entity creation (Individual vs Company).
   * Only the core is expected (type, name, status, an individual's first name): whatever else is
   * absent is stored as NULL, and reported by `memberMissingFields` until it is filled in.
   * @param new_member - DTO with member details.
   * @param internal_community_id - Internal community ID for member association.
   * @param query_runner - Database transaction runner.
   * @returns The created specific entity (Individual | Company) or undefined.
   */
  async sharedAddMember(
    new_member: CreateMemberDTO,
    internal_community_id: number,
    query_runner: QueryRunner,
  ): Promise<Individual | Company | undefined> {
    // const internal_community_id = await this.authContext.getInternalCommunityId(query_runner);
    const home_address = new_member.home_address ? await this.address_repository.addAddress(new_member.home_address, query_runner) : null;
    const billing_address = new_member.billing_address ? await this.address_repository.addAddress(new_member.billing_address, query_runner) : null;
    const member_model = query_runner.manager.create(Member, {
      name: new_member.name,
      member_type: new_member.member_type,
      status: new_member.status,
      IBAN: new_member.iban ?? null,
      home_address: home_address, // Link the saved address entity
      billing_address: billing_address, // Link the saved address entity
      community: { id: internal_community_id },
    });
    const saved_member = await this.member_repository.saveMember(member_model, query_runner);
    await this.recordMemberStatus(internal_community_id, saved_member.id, null, new_member.status, new_member.member_type, query_runner);
    let manager: Manager | undefined = undefined;
    if (new_member.manager) {
      const new_manager = query_runner.manager.create(Manager, {
        NRN: new_member.manager.NRN,
        email: new_member.manager.email,
        name: new_member.manager.name,
        surname: new_member.manager.surname,
        phone_number: new_member.manager.phone_number,
        community: { id: internal_community_id },
      });
      // On `query_runner`, like every other write here: a failed creation must not leave an orphaned manager.
      manager = await this.member_repository.saveManager(new_manager, query_runner);
      if (!manager) {
        logger.error({ operation: "sharedAddMember" }, "Error while saving new guardian to the database");
        throw new AppError(MEMBER_ERRORS.ADD_MEMBER.DATABASE_ADD, 400);
      }
    }
    // 4. Create Sub-Entity (Individual or Company)
    if (new_member.member_type === MemberType.INDIVIDUAL) {
      const individual_model = query_runner.manager.create(Individual, {
        id: saved_member.id, // Shared Primary Key
        first_name: new_member.first_name,
        NRN: new_member.NRN ?? null,
        email: new_member.email ?? null,
        phone_number: new_member.phone_number ?? null,
        social_rate: new_member.social_rate ?? false,
        manager: manager ?? null,
      });

      return await this.member_repository.saveIndividual(individual_model, query_runner);
    } else if (new_member.member_type === MemberType.COMPANY) {
      const company_model = query_runner.manager.create(Company, {
        id: saved_member.id, // Shared Primary Key
        vat_number: new_member.vat_number ?? null,
        manager: manager ?? null,
      });

      return await this.member_repository.saveCompany(company_model, query_runner);
    }
  }

  /**
   * Adds a new member to the community (Public API).
   * Wraps shared logic in a transaction.
   * @param new_member - DTO for creation.
   * @param query_runner - Database transaction runner.
   * @throws AppError if database operation fails.
   */
  @Transactional()
  async addMember(new_member: CreateMemberDTO, query_runner?: QueryRunner): Promise<void> {
    if (!query_runner) {
      logger.error({ operation: "addMember" }, "Query runner undefined");
      throw new AppError(MEMBER_ERRORS.DATABASE.QUERY_RUNNER_MANDATORY, 400);
    }
    try {
      const internal_community_id = await this.authContext.getInternalCommunityId(query_runner);
      const result = await this.sharedAddMember(new_member, internal_community_id, query_runner);
      if (result) {
        await this.auditLogService.log(
          {
            action: AUDIT_ACTIONS.MEMBER_CREATED,
            entity_type: "member",
            entity_id: String(result.id),
            payload: {
              name: new_member.name,
              member_type: new_member.member_type,
              status: new_member.status,
              ...(new_member.member_type === MemberType.INDIVIDUAL
                ? { first_name: new_member.first_name, email: new_member.email }
                : { vat_number: new_member.vat_number }),
            },
          },
          query_runner,
        );
      }
    } catch (err) {
      logger.error({ operation: "addMember", error: err }, "An error happened during adding a new member");
      throw new AppError(MEMBER_ERRORS.ADD_MEMBER.DATABASE_ADD, 400);
    }
  }
  /**
   * Deletes a member.
   * @param id_member - ID of the member.
   * @param query_runner - Database transaction runner.
   * @throws AppError if deletion fails or affects != 1 row.
   */
  @Transactional()
  async deleteMember(id_member: number, query_runner?: QueryRunner): Promise<void> {
    const active_meters = await this.meter_repository.countActiveMeterDataForMember(id_member, query_runner);
    if (active_meters > 0) {
      logger.warn({ operation: "deleteMember", id_member }, "Cannot delete a member that still has active meters");
      throw new AppError(MEMBER_ERRORS.INTEGRITY.MEMBER_HAS_ACTIVE_METERS, 409);
    }
    try {
      const existing = await this.member_repository.getMember(id_member, query_runner);
      const deleted_result: DeleteResult = await this.member_repository.deleteMember(id_member, query_runner);
      if (deleted_result.affected !== 1) {
        logger.error({ operation: "deleteMemberLink" }, "The deletion of member failed, affected is not equal to one");
        throw new AppError(MEMBER_ERRORS.DELETE_MEMBER.DATABASE_DELETE, 400);
      }
      if (existing) {
        await this.recordMemberStatus(null, id_member, existing.status, null, existing.member_type, query_runner);
      }
      await this.auditLogService.log(
        {
          action: AUDIT_ACTIONS.MEMBER_DELETED,
          entity_type: "member",
          entity_id: String(id_member),
          payload: {},
        },
        query_runner,
      );
    } catch (err) {
      if (isAppErrorLike(err)) {
        throw err;
      }
      logger.error({ operation: "deleteMemberLink", error: err }, "The deletion of member failed, exception");
      throw new AppError(MEMBER_ERRORS.DELETE_MEMBER.DATABASE_DELETE, 400);
    }
  }
  /**
   * Deletes the link between a member and a user account.
   * @param id_member - ID of the member.
   * @param query_runner - Database transaction runner.
   * @throws AppError if deletion fails.
   */
  @Transactional()
  async deleteMemberLink(id_member: number, query_runner?: QueryRunner): Promise<void> {
    try {
      const deleted_result: DeleteResult = await this.member_repository.deleteMemberLink(id_member, query_runner);
      if (deleted_result.affected !== 1) {
        logger.error({ operation: "deleteMemberLink" }, "The deletion of member link failed, affected is not equal to one");
        throw new AppError(MEMBER_ERRORS.DELETE_MEMBER_LINK.DATABASE_DELETE, 400);
      }
      await this.auditLogService.log(
        {
          action: AUDIT_ACTIONS.MEMBER_USER_LINK_DELETED,
          entity_type: "member_user_link",
          entity_id: String(id_member),
          payload: {},
        },
        query_runner,
      );
    } catch (err) {
      if (isAppErrorLike(err)) {
        throw err;
      }
      logger.error({ operation: "deleteMemberLink", error: err }, "The deletion of member link failed, exception");
      throw new AppError(MEMBER_ERRORS.DELETE_MEMBER_LINK.DATABASE_DELETE, 400);
    }
  }

  /**
   * Retrieves full details of a specific member.
   * @param id_member - ID of the member.
   * @returns Full DTO (Individual or Company).
   * @throws AppError if member not found.
   */
  async getMember(id_member: number): Promise<IndividualDTO | CompanyDTO> {
    const value: Member | null = await this.member_repository.getFullMember(id_member);
    if (!value) {
      logger.error({ operation: "getMember" }, `No member found with id ${id_member} found`);
      throw new AppError(MEMBER_ERRORS.GET_MEMBER.NOT_FOUND, 400);
    }
    return toMemberDTO(value);
  }

  /**
   * Retrieves a paginated list of members (partial view).
   * @param query - Filtering/paging parameters.
   * @returns Tuple [List, Pagination].
   */
  async getMembersList(query: MemberPartialQuery): Promise<[MembersPartialDTO[], Pagination]> {
    const [values, total]: [Member[], number] = await this.member_repository.getMembersList(query);
    const return_values = values.map((value) => toMemberPartialWithCompletenessDTO(value));
    const total_pages = Math.ceil(total / query.limit);
    return [return_values, { page: query.page, limit: query.limit, total: total, total_pages: total_pages }];
  }
  /**
   * Invites a user to become a member (creates association).
   * Without an explicit email, the invitation goes to the one on the member's record: the
   * individual's, or the company's manager's. That field is optional, so it may not exist.
   * @param patched_member_invite_user - DTO containing user email.
   * @param query_runner - Database transaction runner.
   * @throws AppError if member not found, if there is no email to invite, or DB error.
   */
  @Transactional()
  async patchMemberLink(patched_member_invite_user: PatchMemberInviteUserDTO, query_runner?: QueryRunner): Promise<void> {
    const given_email = patched_member_invite_user.user_email;
    const value: Member | null = given_email
      ? await this.member_repository.getMember(patched_member_invite_user.id_member, query_runner)
      : await this.member_repository.getFullMember(patched_member_invite_user.id_member, query_runner);
    if (!value) {
      logger.error({ operation: "patchMemberLink" }, `No member found with id ${patched_member_invite_user.id_member} found`);
      throw new AppError(MEMBER_ERRORS.PATCH_MEMBER_LINK.MEMBER_NOT_FOUND, 400);
    }
    const user_email = (given_email || value.individual_details?.email || value.company_details?.manager?.email || "").trim();
    if (!user_email) {
      logger.warn({ operation: "patchMemberLink", id_member: value.id }, "Cannot invite a member whose record has no email");
      throw new AppError(MEMBER_ERRORS.PATCH_MEMBER_LINK.MEMBER_WITHOUT_EMAIL, 400);
    }
    // The request's own email is validated; the record's may predate the check on a manager's.
    if (!isEmail(user_email)) {
      const { errorCode, message } = MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.EMAIL;
      throw new AppError(new LocalError(errorCode, message, "user_email"), 422);
    }
    try {
      await this.member_repository.addInvitationToMember(patched_member_invite_user.id_member, user_email, query_runner);
      await this.auditLogService.log(
        {
          action: AUDIT_ACTIONS.MEMBER_USER_LINK_INVITED,
          entity_type: "member_user_link",
          entity_id: String(patched_member_invite_user.id_member),
          payload: { user_email },
        },
        query_runner,
      );
    } catch (err) {
      logger.error({ operation: "patchMemberLink", error: err }, "An exception occurred while inviting a user to become member");
      throw new AppError(MEMBER_ERRORS.PATCH_MEMBER_LINK.DATABASE_ADD, 400);
    }
  }
  /**
   * Updates the status of a member.
   * @param patched_member_status - DTO with new status.
   * @param query_runner - Database transaction runner.
   * @throws AppError if member not found or DB error.
   */
  @Transactional()
  async patchMemberStatus(patched_member_status: PatchMemberStatusDTO, query_runner?: QueryRunner): Promise<void> {
    const value: Member | null = await this.member_repository.getMember(patched_member_status.id_member, query_runner);
    if (!value) {
      logger.error({ operation: "patchMemberStatus" }, `No member found with id ${patched_member_status.id_member} found`);
      throw new AppError(MEMBER_ERRORS.PATCH_MEMBER_STATUS.MEMBER_NOT_FOUND, 400);
    }
    if (patched_member_status.status === MemberStatus.INACTIVE) {
      const active_meters = await this.meter_repository.countActiveMeterDataForMember(patched_member_status.id_member, query_runner);
      if (active_meters > 0) {
        logger.warn(
          { operation: "patchMemberStatus", id_member: patched_member_status.id_member },
          "Cannot deactivate a member that still has active meters",
        );
        throw new AppError(MEMBER_ERRORS.INTEGRITY.MEMBER_HAS_ACTIVE_METERS, 409);
      }
    }
    const status_before = value.status;
    value.status = patched_member_status.status;
    try {
      await this.member_repository.saveMember(value, query_runner);
      await this.recordMemberStatus(null, value.id, status_before, value.status, value.member_type, query_runner);
      await this.auditLogService.log(
        {
          action: AUDIT_ACTIONS.MEMBER_UPDATED,
          entity_type: "member",
          entity_id: String(patched_member_status.id_member),
          payload: { changed_fields: ["status"], status: patched_member_status.status },
        },
        query_runner,
      );
    } catch (err) {
      logger.error({ operation: "patchMemberStatus", error: err }, "An exception occurred while patching the member status");
      throw new AppError(MEMBER_ERRORS.PATCH_MEMBER_STATUS.DATABASE_UPDATE, 400);
    }
  }
  /**
   * The address a member ends up with: the update merged into the current one, found or created.
   *
   * An address is whole or absent. A member may have none yet, in which case the update has to bring
   * all of it; and a blank part must not erase one of an address that is complete. A part the stored
   * address already lacks is left as it is: an old record stays editable.
   * @throws AppError if the update leaves the address without a street, number, postcode or city, or
   *   on a DB error.
   */
  private async saveMergedAddress(current: Address | null, update: UpdateAddressDTO, query_runner: QueryRunner): Promise<Address> {
    const merged = (part: "street" | "number" | "postcode" | "city"): string => {
      const stored = current?.[part] ?? "";
      const next = update[part] === undefined ? stored : (update[part] ?? "").trim();
      if (next.trim() === "" && (!current || stored.trim() !== "")) {
        logger.warn({ operation: "updateMember", part }, "An address of the update is incomplete");
        throw new AppError(MEMBER_ERRORS.UPDATE_MEMBER.ADDRESS_INCOMPLETE, 400);
      }
      return next;
    };
    const next: CreateAddressDTO = {
      street: merged("street"),
      number: merged("number"),
      city: merged("city"),
      postcode: merged("postcode"),
      supplement: (update.supplement === undefined ? current?.supplement : update.supplement)?.trim() || undefined,
      // Where the address was picked from. It describes the address sent, not the current one.
      country: update.country ?? current?.country,
      best_address_id: update.best_address_id,
      latitude: update.latitude ?? undefined,
      longitude: update.longitude ?? undefined,
    };
    try {
      // This will either find an existing matching address ID or create a new one
      return await this.address_repository.addAddress(next, query_runner);
    } catch (err) {
      logger.error({ operation: "updateMember", error: err }, `An error occured while saving/fetching the address`);
      throw new AppError(MEMBER_ERRORS.UPDATE_MEMBER.DATABASE_SAVE_ADDRESS, 400);
    }
  }

  /**
   * The manager a member ends up with: the update merged into the one it has, on the SAME row, or a
   * new one. Saved here, on `query_runner`: the relation has no cascade, so saving the member's
   * details alone would drop the edits, and a later failure must roll them back too.
   * @param failure - The error to answer with when the row cannot be saved.
   * @throws AppError if what the update changes is not valid, or on a DB error.
   */
  private async saveMergedManager(
    current: Manager | null,
    update: UpdateManagerDTO,
    id_community: number,
    failure: LocalError,
    query_runner: QueryRunner,
  ): Promise<Manager> {
    const merged = (field: "NRN" | "name" | "surname" | "email"): string => (update[field] === undefined ? current?.[field] : update[field]) ?? "";
    const next: CreateManagerDTO = {
      NRN: merged("NRN"),
      name: merged("name"),
      surname: merged("surname"),
      email: merged("email"),
      phone_number: update.phone_number === undefined ? current?.phone_number : update.phone_number,
    };
    await validateChanges(CreateManagerDTO, next, current);
    const manager = current ? Object.assign(current, next) : query_runner.manager.create(Manager, { ...next, community: { id: id_community } });
    try {
      return await this.member_repository.saveManager(manager, query_runner);
    } catch (err) {
      logger.error({ operation: "updateMember", error: err }, "Error while updating guardian to the database");
      throw new AppError(failure, 400);
    }
  }

  /**
   * Updates an existing member's details.
   * Handles address updates (create new/link) and type-specific details.
   *
   * A field left out is unchanged; an optional one sent null is cleared. An address or a manager sent
   * null is detached: its row stays, since other records may share it (addresses are deduplicated)
   * and nothing here deletes an orphan. An account already linked or invited stays so, whatever
   * becomes of the email it was invited with.
   * @param update_dto - DTO with updated fields.
   * @param query_runner - Database transaction runner.
   * @throws AppError if member not found or DB error.
   */
  @Transactional()
  async updateMember(update_dto: UpdateMemberDTO, query_runner?: QueryRunner): Promise<void> {
    if (!query_runner) {
      logger.error({ operation: "updateMember" }, "Query runner undefined");
      throw new AppError(MEMBER_ERRORS.DATABASE.QUERY_RUNNER_MANDATORY, 400);
    }

    // 1. Fetch existing member with details
    const member = await this.member_repository.getFullMember(update_dto.id, query_runner);

    if (!member) {
      logger.error({ operation: "updateMember" }, `No member found with id ${update_dto.id}`);
      throw new AppError(MEMBER_ERRORS.UPDATE_MEMBER.MEMBER_NOT_FOUND, 400);
    }

    // 2. Same integrity guard as patchMemberStatus, checked before any write. Only a change
    // TO INACTIVE is refused: PENDING is never blocked, and re-sending INACTIVE is not a change.
    if (update_dto.status === MemberStatus.INACTIVE && member.status !== MemberStatus.INACTIVE) {
      const active_meters = await this.meter_repository.countActiveMeterDataForMember(update_dto.id, query_runner);
      if (active_meters > 0) {
        logger.warn({ operation: "updateMember", id_member: update_dto.id }, "Cannot deactivate a member that still has active meters");
        throw new AppError(MEMBER_ERRORS.INTEGRITY.MEMBER_HAS_ACTIVE_METERS, 409);
      }
    }

    // The DTO cannot refuse it: it does not know the member's type, and a company has no first name.
    if (member.member_type === MemberType.INDIVIDUAL && update_dto.first_name === null) {
      const { errorCode, message } = MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY;
      throw new AppError(new LocalError(errorCode, message, "first_name"), 422);
    }

    const changed_fields = changedFields(update_dto, member);
    const status_before = member.status;
    if (update_dto.name !== undefined) member.name = update_dto.name;
    if (update_dto.status !== undefined) member.status = update_dto.status;
    if (update_dto.iban !== undefined) member.IBAN = update_dto.iban;

    // 3. Handle Home Address Change (Create/Link New, or detach)
    if (update_dto.home_address !== undefined) {
      member.home_address = update_dto.home_address && (await this.saveMergedAddress(member.home_address, update_dto.home_address, query_runner));
    }

    // 4. Handle Billing Address Change (Create/Link New, or detach)
    if (update_dto.billing_address !== undefined) {
      member.billing_address =
        update_dto.billing_address && (await this.saveMergedAddress(member.billing_address, update_dto.billing_address, query_runner));
    }

    // 5. Save Base Member (Update links to addresses and base fields)
    try {
      await this.member_repository.saveMember(member, query_runner);
      await this.recordMemberStatus(member.community?.id ?? null, member.id, status_before, member.status, member.member_type, query_runner);
    } catch (err) {
      logger.error({ operation: "updateMember", error: err }, `An error occured while saving/updating the member`);
      throw new AppError(MEMBER_ERRORS.UPDATE_MEMBER.DATABASE_SAVE_MEMBER, 400);
    }

    // 6. Update Sub-Entity (Polymorphic Logic)
    // We strictly respect the EXISTING member.member_type

    if (member.member_type === MemberType.INDIVIDUAL && member.individual_details) {
      const ind = member.individual_details;

      if (update_dto.first_name) ind.first_name = update_dto.first_name;
      if (update_dto.NRN !== undefined) ind.NRN = update_dto.NRN;
      if (update_dto.email !== undefined) ind.email = update_dto.email;
      if (update_dto.phone_number !== undefined) ind.phone_number = update_dto.phone_number;
      if (update_dto.social_rate !== undefined) ind.social_rate = update_dto.social_rate ?? false;
      if (update_dto.manager !== undefined) {
        const failure = MEMBER_ERRORS.UPDATE_MEMBER.DATABASE_SAVE_MEMBER;
        ind.manager =
          update_dto.manager && (await this.saveMergedManager(ind.manager, update_dto.manager, member.community.id, failure, query_runner));
      }
      try {
        await this.member_repository.saveIndividual(ind, query_runner);
      } catch (err) {
        logger.error({ operation: "updateMember", error: err }, `An error occured while saving/updating the individual`);
        throw new AppError(MEMBER_ERRORS.UPDATE_MEMBER.DATABASE_SAVE_INDIVIDUAL, 400);
      }
    } else if (member.member_type === MemberType.COMPANY && member.company_details) {
      const comp = member.company_details;

      if (update_dto.vat_number !== undefined) comp.vat_number = update_dto.vat_number;
      if (update_dto.manager !== undefined) {
        const failure = MEMBER_ERRORS.UPDATE_MEMBER.DATABASE_SAVE_COMPANY;
        comp.manager =
          update_dto.manager && (await this.saveMergedManager(comp.manager, update_dto.manager, member.community.id, failure, query_runner));
      }

      try {
        await this.member_repository.saveCompany(comp, query_runner);
      } catch (err) {
        logger.error({ operation: "updateMember", error: err }, `An error occured while saving/updating the company`);
        throw new AppError(MEMBER_ERRORS.UPDATE_MEMBER.DATABASE_SAVE_COMPANY, 400);
      }
    }

    await this.auditLogService.log(
      {
        action: AUDIT_ACTIONS.MEMBER_UPDATED,
        entity_type: "member",
        entity_id: String(update_dto.id),
        payload: { changed_fields },
      },
      query_runner,
    );

    // Notify the member's linked user account(s) and guardian (minus the actor).
    // `publish` never raises and runs in a SAVEPOINT on `query_runner`, so it
    // needs no try/catch here. The audience lookup deliberately sits outside any
    // swallow: a repository failure there is a real error, not a best-effort
    // side effect, and should fail the update.
    // INFORMATIONAL / INAPP: this fires on any of a dozen fields, including a
    // phone-number typo fix, so it must stay mutable once preferences ship.
    const audience = await this.member_repository.getMemberNotificationAudience(update_dto.id, query_runner);
    if (audience && audience.userIds.length > 0) {
      await this.notificationService.publish(
        {
          type: NOTIFICATION_TYPES.MEMBER_UPDATED,
          data: { member_id: update_dto.id, changed_fields },
          target: { kind: "users", userIds: audience.userIds, communityId: audience.communityId },
          category: NotificationCategory.INFORMATIONAL,
          channels: [NotificationChannel.INAPP],
        },
        query_runner,
      );
    }
  }

  /**
   * Retrieves the link status between a member and a user.
   * Checks for active link or pending invitation.
   * @param id_member - ID of the member.
   * @param query - Email of the user targetted by the query; any linked or invited user without one
   * @returns MemberLinkDTO struct.
   */
  async getMemberLink(id_member: number, query: MemberLinkQueryDTO): Promise<MemberLinkDTO> {
    // Check if member link exist
    const member_link = await this.member_repository.getMemberLink(id_member, query);
    if (member_link) {
      return {
        user_email: member_link.user?.email,
        status: MemberStatus.ACTIVE,
        user_id: member_link.user?.id,
        id: member_link.id,
      };
    }
    // Otherwise, check if an invitation exist
    const member_invitation: UserMemberInvitation | null = await this.member_repository.getMemberInvitation(id_member, query);
    if (member_invitation) {
      return {
        user_email: member_invitation.userEmail,
        status: MemberStatus.PENDING,
        user_id: member_invitation.user ? member_invitation.user.id : undefined,
        id: member_invitation.id,
      };
    }
    return {
      status: MemberStatus.INACTIVE,
    };
  }
}
