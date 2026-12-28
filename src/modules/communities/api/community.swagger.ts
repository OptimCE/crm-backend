export const CommunityParameters = {
  CommunityMapQuery: {
    name: "filters",
    in: "query",
    description: "Optional regulator filter for the public communities map",
    required: false,
    schema: { $ref: "#/components/schemas/CommunityMapQuery" },
    style: "form",
    explode: true,
    example: { regulator: "BE-WAL-CWAPE" },
  },
  CommunityId: {
    name: "id_community",
    in: "path",
    required: true,
    schema: { type: "integer" },
    description: "ID of the community",
    example: 1,
  },
  UserId: {
    name: "id_user",
    in: "path",
    required: true,
    schema: { type: "integer" },
    description: "ID of the user",
    example: 42,
  },
  CommunityQuery: {
    name: "filters",
    in: "query",
    description: "Pagination and sort options for communities",
    required: false,
    schema: { $ref: "#/components/schemas/CommunityQueryDTO" },
    style: "form",
    explode: true,
    example: {
      name: "Résidence",
      sort_name: "ASC",
      page: 1,
      limit: 10,
    },
  },
  CommunityUsersQuery: {
    name: "filters",
    in: "query",
    description: "Pagination and filter options for community users",
    required: false,
    schema: { $ref: "#/components/schemas/CommunityUsersQueryDTO" },
    style: "form",
    explode: true,
    example: {
      email: "john.doe",
      role: "member",
      sort_email: "ASC",
    },
  },
  SharingOperationPartialQuery: {
    name: "filters",
    in: "query",
    description: "Pagination and sort options for sharing operations",
    required: false,
    schema: { $ref: "#/components/schemas/SharingOperationPartialQuery" },
    style: "form",
    explode: true,
    example: {
      page: 1,
      limit: 10,
    },
  },
};

export const CommunityResponses = {
  CommunityMapSuccess: {
    description: "Public communities with the NIS codes their public operations cover",
    content: {
      "application/json": {
        schema: {
          error_code: 0,
          data: {
            type: "array",
            items: { $ref: "#/components/schemas/PublicCommunityMapDTO" },
          },
        },
        example: {
          error_code: 0,
          data: [
            {
              id: 1,
              name: "Communaute Test",
              regulator: "BE-WAL-CWAPE",
              nis_codes: [21004, 21009],
              public_operations_count: 2,
            },
          ],
        },
      },
    },
  },
  CommunitiesListSuccess: {
    description: "Successful list of all communities with public sharing operations",
    content: {
      "application/json": {
        schema: {
          error_code: 0,
          data: {
            type: "array",
            items: { $ref: "#/components/schemas/PublicCommunityDTO" },
          },
          pagination: { $ref: "#/components/schemas/Pagination" },
        },
        example: {
          error_code: 0,
          data: [
            {
              id: 1,
              name: "Test Community",
              logo_url: "communities/1/logo.png",
              logo_presigned_url: "https://minio.example.com/communities/1/logo.png?X-Amz-Signature=...",
            },
          ],
          pagination: {
            page: 1,
            limit: 10,
            total: 1,
            total_pages: 1,
          },
        },
      },
    },
  },
  RegulatorsListSuccess: {
    description: "Successful list of valid regulators (reference data)",
    content: {
      "application/json": {
        schema: {
          error_code: 0,
          data: {
            type: "array",
            items: {
              type: "object",
              properties: {
                code: { type: "string" },
                label: { type: "string" },
                region: { type: "string" },
                country: { type: "string" },
                active: { type: "boolean" },
              },
            },
          },
        },
        example: {
          error_code: 0,
          data: [
            { code: "BE-WAL-CWAPE", label: "CWaPE", region: "Wallonia", country: "BE", active: true },
            { code: "BE-BRU-BRUGEL", label: "Brugel", region: "Brussels", country: "BE", active: false },
            { code: "BE-VLA-VREG", label: "VREG", region: "Flanders", country: "BE", active: false },
          ],
        },
      },
    },
  },
  PublicCommunityDetailSuccess: {
    description: "Public detail of a public community: presentation and public contact only",
    content: {
      "application/json": {
        schema: {
          error_code: 0,
          data: { $ref: "#/components/schemas/PublicCommunityDetailDTO" },
        },
        example: {
          error_code: 0,
          data: {
            id: 1,
            name: "Test Community",
            regulator: "BE-WAL-CWAPE",
            logo_presigned_url: null,
            description: "A test community description",
            website_url: "https://test-community.example.com",
            headquarters_address: null,
            contact_email: "contact@test-community.example.com",
            contact_phone: "+32 470 12 34 56",
          },
        },
      },
    },
  },
  CommunityDetailSuccess: {
    description: "Successful community detail response",
    content: {
      "application/json": {
        schema: {
          error_code: 0,
          data: { $ref: "#/components/schemas/CommunityDetailDTO" },
        },
        example: {
          error_code: 0,
          data: {
            id: 1,
            name: "Test Community",
            auth_community_id: "aaaa",
            created_at: "2024-01-01T00:00:00.000Z",
            updated_at: "2024-01-01T00:00:00.000Z",
            member_count: 4,
            regulator: "BE-WAL-CWAPE",
            description: "A test community description",
          },
        },
      },
    },
  },
  CommunityDashboardSuccess: {
    description: "Successful community readiness aggregate response",
    content: {
      "application/json": {
        schema: {
          error_code: 0,
          data: { $ref: "#/components/schemas/CommunityDashboardDTO" },
        },
        example: {
          error_code: 0,
          data: {
            as_of: "2026-08-05",
            members: { total: 12, active: 9, inactive: 1, pending: 2, without_user_account: 5, incomplete: 3 },
            meters: {
              total: 14,
              active: 11,
              inactive: 0,
              waiting_grd: 2,
              waiting_manager: 1,
              without_active_data: 0,
              not_in_sharing_operation: 1,
              incomplete: 4,
            },
            sharing_operations: {
              total: 3,
              without_valid_key: 1,
              with_pending_key: 1,
              operations_without_valid_key: [{ id: 2, name: "Public Wind Sharing" }],
            },
            invitations: { member_pending: 4, member_to_be_encoded: 2, manager_pending: 1 },
            legal_info: {
              missing_fields: ["vat_number", "iban", "headquarters_address"],
              complete: false,
            },
          },
        },
      },
    },
  },
  CommunitySharingOperationsSuccess: {
    description: "Successful list of sharing operations for a community",
    content: {
      "application/json": {
        schema: {
          error_code: 0,
          data: {
            type: "array",
            items: { $ref: "#/components/schemas/SharingOperationPartialDTO" },
          },
          pagination: { $ref: "#/components/schemas/Pagination" },
        },
        example: {
          error_code: 0,
          data: [
            {
              id: 1,
              name: "Public Solar Sharing",
              type: 1,
              is_public: true,
              created_at: "2024-01-01T00:00:00.000Z",
              updated_at: "2024-01-01T00:00:00.000Z",
            },
          ],
          pagination: {
            page: 1,
            limit: 10,
            total: 1,
            total_pages: 1,
          },
        },
      },
    },
  },
  MyCommunitiesGetSuccess: {
    description: "Successful list of my communities",
    content: {
      "application/json": {
        schema: {
          error_code: 0,
          data: {
            type: "array",
            items: { $ref: "#/components/schemas/MyCommunityDTO" },
          },
          pagination: { $ref: "#/components/schemas/Pagination" },
        },
        example: {
          error_code: 0,
          data: [
            {
              id: 1,
              auth_community_id: "auth0|123456",
              name: "Résidence Les Lilas",
              role: "admin",
            },
            {
              id: 2,
              auth_community_id: "auth0|789012",
              name: "Immeuble Central",
              role: "member",
            },
          ],
          pagination: {
            page: 1,
            limit: 10,
            total: 2,
          },
        },
      },
    },
  },
  CommunityUsersGetSuccess: {
    description: "Successful list of community users",
    content: {
      "application/json": {
        schema: {
          error_code: 0,
          data: {
            type: "array",
            items: { $ref: "#/components/schemas/UsersCommunityDTO" },
          },
          pagination: { $ref: "#/components/schemas/Pagination" },
        },
        example: {
          error_code: 0,
          data: [
            {
              id_user: 101,
              id_community: 1,
              email: "jane.doe@example.com",
              role: "gestionnaire",
            },
            {
              id_user: 102,
              id_community: 1,
              email: "bob.smith@example.com",
              role: "member",
            },
          ],
          pagination: {
            page: 1,
            limit: 10,
            total: 2,
          },
        },
      },
    },
  },
  CommunityAdminsGetSuccess: {
    description: "Successful list of community admins & managers",
    content: {
      "application/json": {
        schema: {
          error_code: 0,
          data: {
            type: "array",
            items: { $ref: "#/components/schemas/UsersCommunityDTO" },
          },
          pagination: { $ref: "#/components/schemas/Pagination" },
        },
        example: {
          error_code: 0,
          data: [
            {
              id_user: 101,
              id_community: 1,
              email: "jane.doe@example.com",
              role: "gestionnaire",
            },
            {
              id_user: 105,
              id_community: 1,
              email: "admin.user@example.com",
              role: "admin",
            },
          ],
          pagination: {
            page: 1,
            limit: 10,
            total: 2,
          },
        },
      },
    },
  },
  CommunityCreateSuccess: {
    description: "Community successfully created",
    content: {
      "application/json": {
        schema: {
          data: { type: "string", example: "success" },
        },
        example: {
          data: "success",
        },
      },
    },
  },
  CommunityUpdateSuccess: {
    description: "Community successfully updated",
    content: {
      "application/json": {
        schema: {
          data: { type: "string", example: "success" },
        },
        example: {
          data: "success",
        },
      },
    },
  },
  CommunityRolePatchSuccess: {
    description: "User role in community successfully patched",
    content: {
      "application/json": {
        schema: {
          data: { type: "string", example: "success" },
        },
        example: {
          data: "success",
        },
      },
    },
  },
  CommunityLeaveSuccess: {
    description: "Successfully left the community",
    content: {
      "application/json": {
        schema: {
          data: { type: "string", example: "success" },
        },
        example: {
          data: "success",
        },
      },
    },
  },
  CommunityKickSuccess: {
    description: "User successfully kicked from the community",
    content: {
      "application/json": {
        schema: {
          data: { type: "string", example: "success" },
        },
        example: {
          data: "success",
        },
      },
    },
  },
  CommunityDeleteSuccess: {
    description: "Community successfully deleted",
    content: {
      "application/json": {
        schema: {
          data: { type: "string", example: "success" },
        },
        example: {
          data: "success",
        },
      },
    },
  },
};
