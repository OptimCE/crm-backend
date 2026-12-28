import { DataSource } from "typeorm";
import config from "config";
import { Community, CommunityUser } from "../../modules/communities/domain/community.models.js";
import { AllocationKey, Consumer, Iteration } from "../../modules/keys/domain/key.models.js";
import { Individual, Company, Manager, Member } from "../../modules/members/domain/member.models.js";
import { Document } from "../../modules/documents/domain/document.models.js";
import { Meter, MeterConsumption, MeterData } from "../../modules/meters/domain/meter.models.js";
import {
  SharingOpConsumption,
  SharingOperation,
  SharingOperationKey,
  SharingOperationMunicipality,
} from "../../modules/sharing_operations/domain/sharing_operation.models.js";
import { User, UserMemberLink } from "../../modules/users/domain/user.models.js";
import { GestionnaireInvitation, UserMemberInvitation } from "../../modules/invitations/domain/invitation.models.js";
import { Address } from "../address/address.models.js";
import { Municipality, MunicipalityPostalCode } from "../../modules/municipalities/domain/municipality.models.js";
import { CommunitySubscription } from "../../modules/annexes_services/domain/annexes-services.models.js";
import { AuditLog } from "../../modules/audit_log/domain/audit-log.models.js";
import { Notification, NotificationPreference, OutboundMessage } from "../../modules/notifications/domain/notification.models.js";
import { UserOnboarding } from "../../modules/onboarding/domain/onboarding.models.js";
import { OutboxEvent } from "../outbox/outbox-event.model.js";
import { RegulatoryLinkStatus } from "../../modules/regulatory/domain/regulatory-link-status.models.js";
import { ExportJob, ExportPart } from "../../modules/exports/domain/export.models.js";

const host: string = config.get("database.host");
const port: number = config.get("database.port");
const username: string = config.get("database.username");
const password: string = config.get("database.password");
const database: string = config.get("database.database");
const logging: boolean = config.get("database.logging");
/**
 * TypeORM DataSource instance for connecting to the PostgreSQL database
 * @type {DataSource} Configured TypeORM DataSource
 */
export const AppDataSource = new DataSource({
  type: "postgres",
  host: host,
  port: port,
  username: username,
  password: password,
  synchronize: false,
  database: database,
  entities: [
    Community,
    Address,
    AllocationKey,
    Iteration,
    Consumer,
    Member,
    Manager,
    Individual,
    Company,
    Document,
    Meter,
    SharingOperation,
    SharingOperationKey,
    MeterData,
    MeterConsumption,
    SharingOpConsumption,
    User,
    UserMemberLink,
    UserMemberInvitation,
    GestionnaireInvitation,
    CommunityUser,
    SharingOperationMunicipality,
    Municipality,
    MunicipalityPostalCode,
    CommunitySubscription,
    AuditLog,
    Notification,
    OutboundMessage,
    NotificationPreference,
    UserOnboarding,
    OutboxEvent,
    RegulatoryLinkStatus,
    ExportJob,
    ExportPart,
  ],
  logging: logging,
  // Defence in depth for tenant scoping: every where/andWhere/orWhere condition is wrapped in its
  // own parentheses, so a condition holding a top-level OR can no longer escape the community scope
  // added next to it (GET /meters?located=false listed every community's meters that way).
  isolateWhereStatements: true,
});
