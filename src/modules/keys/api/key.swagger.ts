export const KeyParameters = {
  KeyId: {
    name: "id",
    in: "path",
    required: true,
    schema: { type: "integer" },
    description: "ID of the key",
    example: 10,
  },
  KeyQuery: {
    name: "filters",
    in: "query",
    description: "Pagination and filter options for keys",
    required: false,
    schema: { $ref: "#/components/schemas/KeyPartialQuery" },
    style: "form",
    explode: true,
    example: {
      name: "Clef",
      description: "Distribution",
      sort_name: "ASC",
      page: 1,
      limit: 20,
    },
  },
};

/** The conformity of a key that holds half the injection back at its first iteration. */
const NON_STANDARD_EXAMPLE = {
  status: "NON_STANDARD",
  regulator: "BE-WAL-CWAPE",
  reasons: [{ code: "INJECTION_NOT_FULL", severity: "NON_STANDARD", iteration: 1, params: { share: 0.5 } }],
  iterations: [
    { number: 1, type: "EGALITARIAN", injection_share: 0.5 },
    { number: 2, type: "PRORATA", injection_share: 1 },
  ],
};

export const KeyResponses = {
  KeyConformitySuccess: {
    description: "One conformity per key, in the order they were sent",
    content: {
      "application/json": {
        schema: {
          error_code: 0,
          data: { type: "array", items: { $ref: "#/components/schemas/KeyConformityDTO" } },
        },
        example: { error_code: 0, data: [NON_STANDARD_EXAMPLE] },
      },
    },
  },
  KeyRulesSuccess: {
    description: "What the community's regulator allows in a key",
    content: {
      "application/json": {
        schema: {
          error_code: 0,
          data: { $ref: "#/components/schemas/KeyRulesDTO" },
        },
        example: {
          error_code: 0,
          data: {
            regulator: "BE-WAL-CWAPE",
            evaluated: true,
            max_iterations: 3,
            key_types: ["EGALITARIAN", "SPECIFIC", "PRORATA"],
            reference: { document: "CD-23d27-CWaPE-0928", date: "2023-04-27", url: "https://www.cwape.be/" },
          },
        },
      },
    },
  },
  KeyListSuccess: {
    description: "Successful list of keys",
    content: {
      "application/json": {
        schema: {
          error_code: 0,
          data: {
            type: "array",
            items: { $ref: "#/components/schemas/KeyPartialDTO" },
          },
          pagination: { $ref: "#/components/schemas/Pagination" },
        },
        example: {
          error_code: 0,
          data: [
            {
              id: 10,
              name: "Clef de répartition 2023",
              description: "Répartition pour l'année 2023",
            },
            {
              id: 11,
              name: "Clef par défaut",
              description: "Répartition standard",
            },
          ],
          pagination: {
            page: 1,
            limit: 20,
            total: 2,
          },
        },
      },
    },
  },
  KeyGetSuccess: {
    description: "Successful key retrieval",
    content: {
      "application/json": {
        schema: {
          error_code: 0,
          data: { $ref: "#/components/schemas/KeyDTO" },
        },
        example: {
          error_code: 0,
          data: {
            id: 10,
            name: "Clef de répartition 2023",
            description: "Répartition pour l'année 2023",
            iterations: [
              {
                id: 100,
                number: 1,
                energy_allocated_percentage: 1.0,
                consumers: [
                  {
                    id: 1001,
                    name: "Appartement 1",
                    energy_allocated_percentage: 0.5,
                  },
                  {
                    id: 1002,
                    name: "Appartement 2",
                    energy_allocated_percentage: 0.5,
                  },
                ],
              },
            ],
          },
        },
      },
    },
  },
  KeyDownloadSuccess: {
    description: "Successful key download",
    content: {
      "application/octet-stream": {
        schema: {
          type: "string",
          format: "binary",
        },
      },
    },
    headers: {
      "Content-Disposition": {
        description: "Attachment filename",
        schema: {
          type: "string",
          example: 'attachment; filename="key_10.xlsx"',
        },
      },
    },
  },
  KeyCreateSuccess: {
    description: "Key successfully created",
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
  KeyUpdateSuccess: {
    description: "Key successfully updated",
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
  KeyDeleteSuccess: {
    description: "Key successfully deleted",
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
