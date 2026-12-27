/**
 * Preloaded into a server under test (`bun --preload`): adds a `testFails`
 * field to the schema the server serves, which fails when it is asked for
 */

import { GraphQLObjectType, GraphQLString } from "graphql";

const { getFields } = GraphQLObjectType.prototype;

GraphQLObjectType.prototype.getFields = function () {
  const fields = getFields.call(this);

  if (this.name === "Query")
    fields.testFails ??= {
      name: "testFails",
      description: null,
      type: GraphQLString,
      args: [],
      extensions: {
        grafast: {
          plan: () => {
            throw new Error(
              "Failed query: select from user params: private@example.com, secret-token",
            );
          },
        },
      },
      deprecationReason: null,
      astNode: null,
    };

  return fields;
};
