import { jest } from "@jest/globals";
import { SUCCESS } from "../../../src/shared/errors/errors.js";
import type { Member } from "../../../src/modules/members/domain/member.models.js";
import { toMemberDTO, toMemberPartialWithCompletenessDTO } from "../../../src/modules/members/shared/to_dto.js";
import { MEMBER_ERRORS } from "../../../src/modules/members/shared/member.errors.js";
import { MemberStatus, MemberType } from "../../../src/modules/members/shared/member.types.js";
import { ORGS_ADMIN } from "../../utils/shared.consts.js";
import type { Address } from "../../../src/shared/address/address.models.js";
import { AddressGeocodeStatus } from "../../../src/shared/address/address.types.js";
import type { Community } from "../../../src/modules/communities/domain/community.models.js";

// --- Mock Data ---
export const mockDate = new Date("2024-01-01T12:00:00.000Z");

const mockAddress: Address = {
  id: 1,
  street: "Main St",
  number: "1",
  city: "Brussels",
  postcode: "1000",
  country: "BE",
  best_address_id: null,
  latitude: null,
  longitude: null,
  geo_precision: null,
  geo_source: null,
  geocoded_at: null,
  geocode_status: AddressGeocodeStatus.NEVER,
  community: null,
  created_at: mockDate,
  updated_at: mockDate,
};

const mockCommunity = { id: 1 };

export const mockIndividualEntity: Member = {
  id: 1,
  name: "John Doe",
  IBAN: "BE1234567890",
  status: MemberStatus.ACTIVE,
  member_type: MemberType.INDIVIDUAL,
  created_at: mockDate,
  updated_at: mockDate,
  home_address: mockAddress,
  billing_address: mockAddress,
  community: mockCommunity as Community,
  individual_details: {
    id: 1,
    first_name: "John",
    NRN: "12345678901",
    email: "john@example.com",
    phone_number: "0470123456",
    social_rate: false,
    manager: null,
    member: {} as Member,
  },
  company_details: undefined,
};

/** An individual holding nothing but the core: what the API accepts since most fields are optional. */
export const mockBareIndividualEntity: Member = {
  ...mockIndividualEntity,
  IBAN: null,
  home_address: null,
  billing_address: null,
  individual_details: { ...mockIndividualEntity.individual_details!, NRN: null, email: null, phone_number: null },
};

export const mockMemberDTO = toMemberDTO(mockIndividualEntity);
export const mockMemberPartialDTO = toMemberPartialWithCompletenessDTO(mockIndividualEntity);

// JSON compatible
export const mockMemberDTOJSON = JSON.parse(JSON.stringify(mockMemberDTO));
export const mockMemberPartialDTOJSON = JSON.parse(JSON.stringify(mockMemberPartialDTO));

// --- Test Cases ---

// 1. Get Members List
export const testCasesGetMembersList = [
  {
    description: "Success",
    query: {},
    status_code: 200,
    orgs: ORGS_ADMIN,
    expected_error_code: SUCCESS,
    expected_data: [mockMemberPartialDTOJSON],
    expected_pagination: { page: 1, limit: 10, total: 1, total_pages: 1 },
    mocks: {
      memberRepo: {
        getMembersList: jest.fn(() => Promise.resolve([[mockIndividualEntity], 1])),
      },
    },
  },
  {
    description: "Fail (DB Error)",
    query: {},
    status_code: 500,
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.EXCEPTION.errorCode,
    expected_data: MEMBER_ERRORS.EXCEPTION.message,
    mocks: {
      memberRepo: {
        getMembersList: jest.fn(() => Promise.reject(new Error("DB Error"))),
      },
    },
  },
];

// 2. Get Member
export const testCasesGetMember = [
  {
    description: "Success (Individual)",
    id: 1,
    status_code: 200,
    orgs: ORGS_ADMIN,
    expected_error_code: SUCCESS,
    expected_data: mockMemberDTOJSON,
    mocks: {
      memberRepo: {
        getFullMember: jest.fn(() => Promise.resolve(mockIndividualEntity)),
      },
    },
  },
  {
    description: "Fail (Not Found)",
    id: 999,
    status_code: 400,
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.GET_MEMBER.NOT_FOUND.errorCode,
    expected_data: MEMBER_ERRORS.GET_MEMBER.NOT_FOUND.message,
    mocks: {
      memberRepo: {
        getFullMember: jest.fn(() => Promise.resolve(null)),
      },
    },
  },
  {
    description: "Fail (DB Error)",
    id: 1,
    status_code: 500,
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.EXCEPTION.errorCode,
    expected_data: MEMBER_ERRORS.EXCEPTION.message,
    mocks: {
      memberRepo: {
        getFullMember: jest.fn(() => Promise.reject(new Error("DB Fail"))),
      },
    },
  },
];

// 3. Get Member Link
export const testCasesGetMemberLink = [
  {
    description: "Success (Active Link)",
    id: 1,
    status_code: 200,
    orgs: ORGS_ADMIN,
    expected_error_code: SUCCESS,
    expected_data: { user_email: "test@test.com", status: 1, user_id: 5, id: 1 }, // 1=ACTIVE
    query: {
      email: "test@test.com",
    },
    mocks: {
      memberRepo: {
        getMemberLink: jest.fn(() => Promise.resolve({ user: { email: "test@test.com", id: 5 }, id: 1 })),
      },
    },
  },
  {
    description: "Success (Pending Invitation)",
    id: 1,
    status_code: 200,
    orgs: ORGS_ADMIN,
    expected_error_code: SUCCESS,
    expected_data: { user_email: "invite@test.com", status: 3, user_id: undefined, id: 1 }, // 3=PENDING
    query: {
      email: "invite@test.com",
    },
    mocks: {
      memberRepo: {
        getMemberLink: jest.fn(() => Promise.resolve(null)),
        getMemberInvitation: jest.fn(() => Promise.resolve({ userEmail: "invite@test.com", user: null, id: 1 })),
      },
    },
  },
  {
    description: "Success (Inactive/No Link)",
    id: 1,
    status_code: 200,
    orgs: ORGS_ADMIN,
    expected_error_code: SUCCESS,
    expected_data: { status: 2 }, // 2=INACTIVE
    query: {
      email: "empty@test.com",
    },
    mocks: {
      memberRepo: {
        getMemberLink: jest.fn(() => Promise.resolve(null)),
        getMemberInvitation: jest.fn(() => Promise.resolve(null)),
      },
    },
  },
  {
    description: "Fail (DB Error)",
    id: 1,
    status_code: 500,
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.EXCEPTION.errorCode,
    expected_data: MEMBER_ERRORS.EXCEPTION.message,
    query: {
      email: "invite@test.com",
    },
    mocks: {
      memberRepo: {
        getMemberLink: jest.fn(() => Promise.reject(new Error("DB Error"))),
      },
    },
  },
  {
    // The member's record may hold no email: any account linked to them answers.
    description: "Success (no email given)",
    id: 1,
    status_code: 200,
    orgs: ORGS_ADMIN,
    expected_error_code: SUCCESS,
    expected_data: { user_email: "self@test.com", status: 1, user_id: 6, id: 2 },
    query: {},
    mocks: {
      memberRepo: {
        getMemberLink: jest.fn(() => Promise.resolve({ user: { email: "self@test.com", id: 6 }, id: 2 })),
      },
    },
  },
  {
    description: "Fail (email wrong format)",
    id: 1,
    status_code: 422,
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.EMAIL.errorCode,
    expected_data: MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.EMAIL.message, // 2=INACTIVE
    translation_field: { field: "email" },
    query: {
      email: "not-an-email",
    },
    mocks: {},
  },
];

// 4. Add Member
const addressNotGiven = jest.fn(() => Promise.resolve(mockAddress));

export const testCasesAddMember = [
  {
    description: "Success (Individual)",
    body: {
      name: "New Member",
      member_type: MemberType.INDIVIDUAL,
      status: MemberStatus.ACTIVE,
      iban: "BE123",
      home_address: { street: "S", number: "1", city: "C", postcode: "1000" },
      billing_address: { street: "S", number: "1", city: "C", postcode: "1000" },
      first_name: "John",
      NRN: "123",
      email: "j@t.com",
      social_rate: false,
    },
    status_code: 200,
    orgs: ORGS_ADMIN,
    expected_error_code: SUCCESS,
    expected_data: "success",
    mocks: {
      authContext: { getInternalCommunityId: jest.fn(() => Promise.resolve(1)) },
      addressRepo: {
        addAddress: jest.fn(() => Promise.resolve(mockAddress)),
      },
      memberRepo: {
        saveMember: jest.fn(() => Promise.resolve({ id: 1 })),
        saveIndividual: jest.fn(() => Promise.resolve({})),
      },
    },
  },
  {
    description: "Success (Individual with the core only)",
    body: { name: "New Member", member_type: MemberType.INDIVIDUAL, status: MemberStatus.ACTIVE, first_name: "John" },
    status_code: 200,
    orgs: ORGS_ADMIN,
    expected_error_code: SUCCESS,
    expected_data: "success",
    expected_not_called: [addressNotGiven],
    mocks: {
      authContext: { getInternalCommunityId: jest.fn(() => Promise.resolve(1)) },
      addressRepo: { addAddress: addressNotGiven },
      memberRepo: {
        saveMember: jest.fn(() => Promise.resolve({ id: 1 })),
        saveIndividual: jest.fn(() => Promise.resolve({})),
      },
    },
  },
  {
    description: "Fail (Validation - Individual without a first name)",
    body: { name: "New Member", member_type: MemberType.INDIVIDUAL, status: MemberStatus.ACTIVE, first_name: " " },
    status_code: 422,
    translation_field: { field: "first_name" },
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY.errorCode,
    expected_data: MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY.message,
    mocks: {},
  },
  {
    description: "Fail (Validation - incomplete address)",
    body: {
      name: "New Member",
      member_type: MemberType.COMPANY,
      status: MemberStatus.ACTIVE,
      home_address: { street: "S", number: "1", city: "", postcode: "1000" },
    },
    status_code: 422,
    translation_field: { field: "city" },
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY.errorCode,
    expected_data: MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY.message,
    mocks: {},
  },
  {
    description: "Fail (Service Error)",
    body: {
      name: "New Member",
      member_type: MemberType.INDIVIDUAL,
      status: MemberStatus.ACTIVE,
      iban: "BE123",
      home_address: { street: "S", number: "1", city: "C", postcode: "1000" },
      billing_address: { street: "S", number: "1", city: "C", postcode: "1000" },
      first_name: "John",
      NRN: "123",
      email: "j@t.com",
      social_rate: false,
    },
    status_code: 400,
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.ADD_MEMBER.DATABASE_ADD.errorCode,
    expected_data: MEMBER_ERRORS.ADD_MEMBER.DATABASE_ADD.message,
    mocks: {
      authContext: { getInternalCommunityId: jest.fn(() => Promise.resolve(1)) },
      addressRepo: { addAddress: jest.fn(() => Promise.reject(new Error("Fail"))) },
    },
  },
];

// 5. Update Member
// The active-meters guard must refuse INACTIVE before any address or member write.
const updateDeactivateAddAddress = jest.fn(() => Promise.resolve(mockAddress));
const updateIncompleteAddAddress = jest.fn(() => Promise.resolve(mockAddress));
const updateDeactivateSaveMember = jest.fn(() => Promise.resolve(mockIndividualEntity));

export const testCasesUpdateMember = [
  {
    description: "Success",
    body: { id: 1, name: "Updated Name" },
    status_code: 200,
    orgs: ORGS_ADMIN,
    expected_error_code: SUCCESS,
    expected_data: "success",
    mocks: {
      memberRepo: {
        getFullMember: jest.fn(() => Promise.resolve(mockIndividualEntity)),
        saveMember: jest.fn(() => Promise.resolve(mockIndividualEntity)),
        saveIndividual: jest.fn(() => Promise.resolve({})),
      },
      addressRepo: {},
    },
  },
  {
    description: "Fail (Not Found)",
    body: { id: 999, name: "Updated Name" },
    status_code: 400,
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.UPDATE_MEMBER.MEMBER_NOT_FOUND.errorCode,
    expected_data: MEMBER_ERRORS.UPDATE_MEMBER.MEMBER_NOT_FOUND.message,
    mocks: {
      memberRepo: {
        getFullMember: jest.fn(() => Promise.resolve(null)),
      },
    },
  },
  {
    description: "Fail (Deactivate with active meters)",
    body: {
      id: 1,
      status: MemberStatus.INACTIVE,
      home_address: { street: "New St", number: "2", city: "Brussels", postcode: "1000" },
    },
    status_code: 409,
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.INTEGRITY.MEMBER_HAS_ACTIVE_METERS.errorCode,
    expected_data: MEMBER_ERRORS.INTEGRITY.MEMBER_HAS_ACTIVE_METERS.message,
    expected_not_called: [updateDeactivateAddAddress, updateDeactivateSaveMember],
    mocks: {
      memberRepo: {
        getFullMember: jest.fn(() => Promise.resolve({ ...mockIndividualEntity })),
        saveMember: updateDeactivateSaveMember,
      },
      addressRepo: { addAddress: updateDeactivateAddAddress },
      meterRepo: {
        countActiveMeterDataForMember: jest.fn(() => Promise.resolve(1)),
      },
    },
  },
  {
    description: "Success (Deactivate without active meters)",
    body: { id: 1, status: MemberStatus.INACTIVE },
    status_code: 200,
    orgs: ORGS_ADMIN,
    expected_error_code: SUCCESS,
    expected_data: "success",
    mocks: {
      memberRepo: {
        getFullMember: jest.fn(() => Promise.resolve({ ...mockIndividualEntity })),
        saveMember: jest.fn(() => Promise.resolve(mockIndividualEntity)),
        saveIndividual: jest.fn(() => Promise.resolve({})),
      },
      meterRepo: {
        countActiveMeterDataForMember: jest.fn(() => Promise.resolve(0)),
      },
    },
  },
  {
    // Only INACTIVE is blocked by active meters; PENDING ("Put on hold") is not.
    description: "Success (PENDING with active meters)",
    body: { id: 1, status: MemberStatus.PENDING },
    status_code: 200,
    orgs: ORGS_ADMIN,
    expected_error_code: SUCCESS,
    expected_data: "success",
    mocks: {
      memberRepo: {
        getFullMember: jest.fn(() => Promise.resolve({ ...mockIndividualEntity })),
        saveMember: jest.fn(() => Promise.resolve(mockIndividualEntity)),
        saveIndividual: jest.fn(() => Promise.resolve({})),
      },
      meterRepo: {
        countActiveMeterDataForMember: jest.fn(() => Promise.resolve(1)),
      },
    },
  },
  {
    // The edit dialog re-sends the current status: an already-INACTIVE member stays editable.
    description: "Success (Already INACTIVE, status unchanged, with active meters)",
    body: { id: 1, name: "Updated Name", status: MemberStatus.INACTIVE },
    status_code: 200,
    orgs: ORGS_ADMIN,
    expected_error_code: SUCCESS,
    expected_data: "success",
    mocks: {
      memberRepo: {
        getFullMember: jest.fn(() => Promise.resolve({ ...mockIndividualEntity, status: MemberStatus.INACTIVE })),
        saveMember: jest.fn(() => Promise.resolve(mockIndividualEntity)),
        saveIndividual: jest.fn(() => Promise.resolve({})),
      },
      meterRepo: {
        countActiveMeterDataForMember: jest.fn(() => Promise.resolve(1)),
      },
    },
  },
  {
    // Nothing to merge into: the member has no address yet.
    description: "Fail (Part of an address for a member that has none)",
    body: { id: 1, home_address: { street: "New St" } },
    status_code: 400,
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.UPDATE_MEMBER.ADDRESS_INCOMPLETE.errorCode,
    expected_data: MEMBER_ERRORS.UPDATE_MEMBER.ADDRESS_INCOMPLETE.message,
    expected_not_called: [updateIncompleteAddAddress],
    mocks: {
      memberRepo: {
        getFullMember: jest.fn(() => Promise.resolve({ ...mockBareIndividualEntity })),
      },
      addressRepo: { addAddress: updateIncompleteAddAddress },
    },
  },
  {
    description: "Success (A whole address for a member that has none)",
    body: { id: 1, home_address: { street: "New St", number: "2", city: "Brussels", postcode: "1000" } },
    status_code: 200,
    orgs: ORGS_ADMIN,
    expected_error_code: SUCCESS,
    expected_data: "success",
    mocks: {
      memberRepo: {
        getFullMember: jest.fn(() => Promise.resolve({ ...mockBareIndividualEntity })),
        saveMember: jest.fn(() => Promise.resolve(mockIndividualEntity)),
        saveIndividual: jest.fn(() => Promise.resolve({})),
      },
      addressRepo: { addAddress: jest.fn(() => Promise.resolve(mockAddress)) },
    },
  },
];

// 6. Patch Status
export const testCasesPatchMemberStatus = [
  {
    description: "Success",
    body: { id_member: 1, status: MemberStatus.INACTIVE },
    status_code: 200,
    orgs: ORGS_ADMIN,
    expected_error_code: SUCCESS,
    expected_data: "success",
    mocks: {
      memberRepo: {
        getMember: jest.fn(() => Promise.resolve(mockIndividualEntity)),
        saveMember: jest.fn(() => Promise.resolve(mockIndividualEntity)),
      },
      meterRepo: {
        countActiveMeterDataForMember: jest.fn(() => Promise.resolve(0)),
      },
    },
  },
  {
    description: "Fail (Not Found)",
    body: { id_member: 999, status: MemberStatus.INACTIVE },
    status_code: 400,
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.PATCH_MEMBER_STATUS.MEMBER_NOT_FOUND.errorCode,
    expected_data: MEMBER_ERRORS.PATCH_MEMBER_STATUS.MEMBER_NOT_FOUND.message,
    mocks: {
      memberRepo: {
        getMember: jest.fn(() => Promise.resolve(null)),
      },
    },
  },
  {
    description: "Fail (Db fail)",
    body: { id_member: 1, status: MemberStatus.INACTIVE },
    status_code: 400,
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.PATCH_MEMBER_STATUS.DATABASE_UPDATE.errorCode,
    expected_data: MEMBER_ERRORS.PATCH_MEMBER_STATUS.DATABASE_UPDATE.message,
    mocks: {
      memberRepo: {
        getMember: jest.fn(() => Promise.resolve(mockIndividualEntity)),
        saveMember: jest.fn(() => Promise.reject(new Error("Fail"))),
      },
      meterRepo: {
        countActiveMeterDataForMember: jest.fn(() => Promise.resolve(0)),
      },
    },
  },
  {
    description: "Fail (Has active meters)",
    body: { id_member: 1, status: MemberStatus.INACTIVE },
    status_code: 409,
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.INTEGRITY.MEMBER_HAS_ACTIVE_METERS.errorCode,
    expected_data: MEMBER_ERRORS.INTEGRITY.MEMBER_HAS_ACTIVE_METERS.message,
    mocks: {
      memberRepo: {
        getMember: jest.fn(() => Promise.resolve(mockIndividualEntity)),
      },
      meterRepo: {
        countActiveMeterDataForMember: jest.fn(() => Promise.resolve(1)),
      },
    },
  },
];

// 7. Patch Invite
export const testCasesPatchMemberInvite = [
  {
    description: "Success",
    body: { id_member: 1, user_email: "new@test.com" },
    status_code: 200,
    orgs: ORGS_ADMIN,
    expected_error_code: SUCCESS,
    expected_data: "success",
    mocks: {
      memberRepo: {
        getMember: jest.fn(() => Promise.resolve(mockIndividualEntity)),
        addInvitationToMember: jest.fn(() => Promise.resolve()),
      },
    },
  },
  {
    description: "Fail (user not found)",
    body: { id_member: 1, user_email: "new@test.com" },
    status_code: 400,
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.PATCH_MEMBER_LINK.MEMBER_NOT_FOUND.errorCode,
    expected_data: MEMBER_ERRORS.PATCH_MEMBER_LINK.MEMBER_NOT_FOUND.message,
    mocks: {
      memberRepo: {
        getMember: jest.fn(() => Promise.resolve(null)),
      },
    },
  },
  {
    description: "Fail (db exception)",
    body: { id_member: 1, user_email: "new@test.com" },
    status_code: 400,
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.PATCH_MEMBER_LINK.DATABASE_ADD.errorCode,
    expected_data: MEMBER_ERRORS.PATCH_MEMBER_LINK.DATABASE_ADD.message,
    mocks: {
      memberRepo: {
        getMember: jest.fn(() => Promise.resolve(mockIndividualEntity)),
        addInvitationToMember: jest.fn(() => Promise.reject(new Error("Fail"))),
      },
    },
  },
  {
    description: "Success (no email given: the one on the record)",
    body: { id_member: 1 },
    status_code: 200,
    orgs: ORGS_ADMIN,
    expected_error_code: SUCCESS,
    expected_data: "success",
    mocks: {
      memberRepo: {
        getFullMember: jest.fn(() => Promise.resolve(mockIndividualEntity)),
        addInvitationToMember: jest.fn(() => Promise.resolve()),
      },
    },
  },
  {
    description: "Fail (no email given and none on the record)",
    body: { id_member: 1, user_email: "" },
    status_code: 400,
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.PATCH_MEMBER_LINK.MEMBER_WITHOUT_EMAIL.errorCode,
    expected_data: MEMBER_ERRORS.PATCH_MEMBER_LINK.MEMBER_WITHOUT_EMAIL.message,
    mocks: {
      memberRepo: {
        getFullMember: jest.fn(() => Promise.resolve(mockBareIndividualEntity)),
      },
    },
  },
];

// 8. Delete Member
export const testCasesDeleteMember = [
  {
    description: "Success",
    id: 1,
    status_code: 200,
    orgs: ORGS_ADMIN,
    expected_error_code: SUCCESS,
    expected_data: "success",
    mocks: {
      memberRepo: {
        deleteMember: jest.fn(() => Promise.resolve({ affected: 1 })),
      },
      meterRepo: {
        countActiveMeterDataForMember: jest.fn(() => Promise.resolve(0)),
      },
    },
  },
  {
    description: "Fail (Not Found/Affected != 1)",
    id: 1,
    status_code: 400,
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.DELETE_MEMBER.DATABASE_DELETE.errorCode,
    expected_data: MEMBER_ERRORS.DELETE_MEMBER.DATABASE_DELETE.message,
    mocks: {
      memberRepo: {
        deleteMember: jest.fn(() => Promise.resolve({ affected: 0 })),
      },
      meterRepo: {
        countActiveMeterDataForMember: jest.fn(() => Promise.resolve(0)),
      },
    },
  },
  {
    description: "Fail (Db error)",
    id: 1,
    status_code: 400,
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.DELETE_MEMBER.DATABASE_DELETE.errorCode,
    expected_data: MEMBER_ERRORS.DELETE_MEMBER.DATABASE_DELETE.message,
    mocks: {
      memberRepo: {
        deleteMember: jest.fn(() => Promise.reject(new Error("Fail"))),
      },
      meterRepo: {
        countActiveMeterDataForMember: jest.fn(() => Promise.resolve(0)),
      },
    },
  },
  {
    description: "Fail (Has active meters)",
    id: 1,
    status_code: 409,
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.INTEGRITY.MEMBER_HAS_ACTIVE_METERS.errorCode,
    expected_data: MEMBER_ERRORS.INTEGRITY.MEMBER_HAS_ACTIVE_METERS.message,
    mocks: {
      meterRepo: {
        countActiveMeterDataForMember: jest.fn(() => Promise.resolve(1)),
      },
    },
  },
];

// 9. Delete Member Link
export const testCasesDeleteMemberLink = [
  {
    description: "Success",
    id: 1,
    status_code: 200,
    orgs: ORGS_ADMIN,
    expected_error_code: SUCCESS,
    expected_data: "success",
    mocks: {
      memberRepo: {
        deleteMemberLink: jest.fn(() => Promise.resolve({ affected: 1 })),
      },
    },
  },
  {
    description: "Fail (Error)",
    id: 1,
    status_code: 400,
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.DELETE_MEMBER_LINK.DATABASE_DELETE.errorCode,
    expected_data: MEMBER_ERRORS.DELETE_MEMBER_LINK.DATABASE_DELETE.message,
    mocks: {
      memberRepo: {
        deleteMemberLink: jest.fn(() => Promise.resolve({ affected: 0 })),
      },
    },
  },
  {
    description: "Fail (Db Error)",
    id: 1,
    status_code: 400,
    orgs: ORGS_ADMIN,
    expected_error_code: MEMBER_ERRORS.DELETE_MEMBER_LINK.DATABASE_DELETE.errorCode,
    expected_data: MEMBER_ERRORS.DELETE_MEMBER_LINK.DATABASE_DELETE.message,
    mocks: {
      memberRepo: {
        deleteMemberLink: jest.fn(() => Promise.reject(new Error("Fail"))),
      },
    },
  },
];
