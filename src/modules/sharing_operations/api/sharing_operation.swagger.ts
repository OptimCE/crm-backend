export const SharingOperationParameters = {
  SharingOperationId: {
    name: "id",
    in: "path",
    required: true,
    schema: { type: "integer" },
    description: "ID of the sharing operation",
    example: 1,
  },
  SharingOperationPartialQuery: {
    name: "filters",
    in: "query",
    description: "Pagination and filter options for sharing operations",
    required: false,
    schema: { $ref: "#/components/schemas/SharingOperationPartialQuery" },
    style: "form",
    explode: true,
    example: {
      name: "Partage Résidence",
      type: 1, // Peer-to-Peer
      sort_name: "ASC",
      page: 1,
      limit: 10,
    },
  },
  SharingOperationMetersQuery: {
    name: "filters",
    in: "query",
    description:
      "Pagination and filter options for the meters of a sharing operation. `type` selects the temporal window: " +
      "1 = PAST (closed participations, optionally narrowed by `start_date_from`/`end_date_to`), " +
      "2 = NOW (valid today), " +
      "3 = FUTURE (snapshot at `future_at`, defaulting to tomorrow), " +
      "4 = AT_DATE (snapshot at `at`, defaulting to today). " +
      "AT_DATE treats both window bounds as inclusive, so a meter whose participation ends exactly on `at` is still returned.",
    required: true,
    schema: { $ref: "#/components/schemas/SharingOperationMetersQuery" },
    style: "form",
    explode: true,
    example: {
      type: 4,
      at: "2026-03-15",
      page: 1,
      limit: 10,
    },
  },
  SharingOperationConsumptionQuery: {
    name: "filters",
    in: "query",
    description: "Date range filters for sharing operation consumptions",
    required: false,
    schema: { $ref: "#/components/schemas/SharingOperationConsumptionQuery" },
    style: "form",
    explode: true,
    example: {
      date_start: "2023-01-01T00:00:00Z",
      date_end: "2023-01-31T23:59:59Z",
    },
  },
};

export const SharingOperationResponses = {
  SharingOperationListSuccess: {
    description: "Successful list of sharing operations",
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
              name: "Partage Résidence",
              type: 1, // Peer-to-Peer
            },
            {
              id: 2,
              name: "Partage Local",
              type: 2,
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
  SharingOperationGetSuccess: {
    description: "Successful sharing operation retrieval",
    content: {
      "application/json": {
        schema: {
          error_code: 0,
          data: { $ref: "#/components/schemas/SharingOperationDTO" },
        },
        example: {
          error_code: 0,
          data: {
            id: 1,
            name: "Partage Résidence",
            type: 1,
            key: {
              id: 10,
              key: {
                id: 5,
                name: "Clé Principale",
              },
              start_date: "2023-01-01T00:00:00Z",
              end_date: "2023-12-31T23:59:59Z",
              status: 1,
            },
            history_keys: [],
            key_waiting_approval: null,
          },
        },
      },
    },
  },
  SharingOperationConsumptionsGetSuccess: {
    description: "Successful sharing operation consumptions retrieval",
    content: {
      "application/json": {
        schema: {
          error_code: 0,
          data: { $ref: "#/components/schemas/SharingOpConsumptionDTO" },
        },
        example: {
          error_code: 0,
          data: {
            id: 1,
            timestamps: ["2023-01-01T00:00:00Z", "2023-01-01T00:15:00Z"],
            gross: [10.5, 11.2],
            net: [10.5, 11.2],
            shared: [5.0, 5.5],
            inj_gross: [2.0, 2.1],
            inj_net: [1.8, 1.9],
            inj_shared: [1.0, 1.0],
          },
        },
      },
    },
  },
  SharingOperationConsumptionsDownloadSuccess: {
    description: "Successful sharing operation consumptions download",
    content: {
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
        schema: {
          type: "string",
          format: "binary",
        },
      },
    },
  },
  SharingOperationCreateSuccess: {
    description: "Sharing operation successfully created",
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
  SharingOperationUpdateSuccess: {
    description: "Sharing operation successfully updated",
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
  SharingOperationAddKeySuccess: {
    description: "Key successfully added to waiting list",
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
  SharingOperationAddMeterSuccess: {
    description: "Meter successfully added to waiting list",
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
  SharingOperationAddConsumptionsSuccess: {
    description: "Consumptions successfully added",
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
  SharingOperationNormalizeConsumptionsSuccess: {
    description:
      "The canonical CSV, UTF-8: one comment line, a header, then one row per quarter-hour. `timestamp` is the start of the quarter-hour (ISO 8601, UTC), empty when the files have no dates. Columns, in kWh: `consumption:<EAN>` (what a meter draws), `injection:<EAN>` (what it injects), `series:<label>` (a column of a generic table). The comment also counts, when there are any, the readings missing from the files and written as 0 (`filled_cells`) and the columns of a RESA workbook left out because they name no EAN (`columns_without_ean`).",
    // Not JSON, so that the gateway streams it: decoding it would take about ten times its size in memory.
    content: {
      "text/csv": {
        schema: { type: "string" },
        example:
          "#optimce-consumption-v1;format=resa;restored_cells=0\ntimestamp,consumption:541448200000000001,injection:541448200000000001\n2025-03-01T00:00:00Z,0.125,0\n",
      },
    },
  },
  SharingOperationPatchKeySuccess: {
    description: "Key status successfully patched",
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
  SharingOperationPatchMeterSuccess: {
    description: "Meter status successfully patched",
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
  SharingOperationDeleteSuccess: {
    description: "Sharing operation successfully deleted",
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
  SharingOperationRemoveMeterSuccess: {
    description: "Meter successfully removed from sharing operation",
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
