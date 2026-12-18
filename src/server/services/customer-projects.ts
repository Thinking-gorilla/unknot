import { and, asc, eq, inArray } from "drizzle-orm";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { customerProjects, customers, projects } from "../db/schema";
import { fail, invalid } from "../http/errors";
import type { Db } from "./accounts";
import { audit } from "./audit";

async function findCustomer(db: Db, actor: Actor, publicId: string, lock = false) {
  const query = db.select().from(customers)
    .where(and(eq(customers.organizationId, actor.organizationId), eq(customers.publicId, publicId)));
  const [customer] = lock ? await query.for("update") : await query;
  if (!customer) throw fail("RESOURCE_NOT_FOUND");
  return customer;
}

async function mappings(db: Db, customerId: number) {
  return db.select({ id: projects.publicId, name: projects.name, isActive: projects.isActive })
    .from(customerProjects)
    .innerJoin(projects, eq(projects.id, customerProjects.projectId))
    .where(eq(customerProjects.customerId, customerId))
    .orderBy(asc(projects.name), asc(projects.id));
}

export async function getCustomerProjects(app: App, actor: Actor, customerId: string) {
  const customer = await findCustomer(app.db, actor, customerId);
  return { items: await mappings(app.db, customer.id) };
}

export async function setCustomerProjects(
  app: App, actor: Actor, publicId: string, projectIds: string[], expectedProjectIds: string[], requestId: string,
) {
  const desired = [...new Set(projectIds)].sort();
  const expected = [...new Set(expectedProjectIds)].sort();
  return app.db.transaction(async (tx) => {
    const customer = await findCustomer(tx, actor, publicId, true);
    const before = (await mappings(tx, customer.id)).map(({ id }) => id).sort();
    if (before.join() !== expected.join()) throw fail("VERSION_CONFLICT");
    if (before.join() !== desired.join()) {
      const selected = desired.length ? await tx.select({ id: projects.id, publicId: projects.publicId, isActive: projects.isActive })
        .from(projects)
        .where(and(eq(projects.organizationId, actor.organizationId), inArray(projects.publicId, desired))) : [];
      if (selected.length !== desired.length || selected.some((project) => !project.isActive && !before.includes(project.publicId))) {
        throw invalid("projectIds", "NOT_ALLOWED");
      }
      await tx.delete(customerProjects).where(eq(customerProjects.customerId, customer.id));
      if (selected.length) {
        await tx.insert(customerProjects).values(selected.map(({ id }) => ({
          organizationId: actor.organizationId, customerId: customer.id, projectId: id,
        })));
      }
      await audit(tx, { actor, requestId }, {
        action: "customer.projects_set", targetType: "customer", targetId: publicId,
        before: { projectIds: before }, after: { projectIds: desired },
      });
    }
    return { items: await mappings(tx, customer.id) };
  });
}

/** 접수 창구가 프로젝트를 지정하지 않았을 때, 활성 매칭이 하나면 자동 연결한다. */
export async function intakeProjectId(db: Db, organizationId: number, customerId: number | null) {
  if (customerId === null) return null;
  const matched = await db.select({ id: projects.id })
    .from(customerProjects)
    .innerJoin(projects, eq(projects.id, customerProjects.projectId))
    .where(and(
      eq(customerProjects.organizationId, organizationId),
      eq(customerProjects.customerId, customerId),
      eq(projects.isActive, true),
    ))
    .limit(2);
  return matched.length === 1 ? matched[0].id : null;
}
