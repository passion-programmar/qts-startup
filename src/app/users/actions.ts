"use server";

import { and, eq, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { categories, users } from "@/db/schema";
import { db, neonSql } from "@/lib/db";
import { forgetExtensionSignIn } from "@/lib/extension-auth";
import { hashPassword, verifyPassword } from "@/lib/password";
import {
  minimumPasswordLength,
  passwordLengthError,
} from "@/lib/password-policy";
import { requireUser } from "@/lib/session";
import {
  isValidBirthday,
  isValidProfileEmail,
  isValidProfileMonth,
  isValidProfilePhone,
  normalizeLinkedInProfile,
  profileMonthOrdinal,
  sortProfileHistoryNewestFirst,
} from "@/server/users/profile-values";
import { defaultPdfTemplate, isPdfTemplate } from "@/server/pdf/pdf-templates";
import { readApplicationFacts } from "@/server/users/application-facts";
import { isManagerCategoryColor } from "@/server/users/manager-category-color";
import { isLinkedInStatus } from "@/server/users/linkedin-status";
import { isDjinniStatus } from "@/server/users/djinni-status";
import { managerCanUseDjinni } from "@/server/users/djinni-access";
import { cleanLinkedInProfileChecks } from "@/server/users/linkedin-profile";
import { openLoginPassword, sealLoginPassword } from "@/server/users/login-password";

export type UserActionState = {
  error: string | null;
  success: string | null;
  // A new candidate's id, so the Add page can open the saved profile in the same tab.
  userId?: string;
};

const emptyState: UserActionState = { error: null, success: null };

export async function createUserAction(
  _previousState: UserActionState,
  formData: FormData,
): Promise<UserActionState> {
  const actor = await requireUser();
  const expectedRole =
    actor.role === "super_admin"
      ? "admin"
      : actor.role === "admin"
        ? "manager"
        : "account";
  const loginName = readText(formData, "loginName", 128);
  const password = readSecret(formData, "password");
  const firstName = readText(formData, "firstName", 120);
  const lastName = readText(formData, "lastName", 120);
  const birthday = readText(formData, "birthday", 10);
  const pdfTemplate = readText(formData, "pdfTemplate", 20) || defaultPdfTemplate;
  const candidateEmail = readText(formData, "candidateEmail", 320);
  const phone = readText(formData, "phone", 64);
  const headline = readText(formData, "headline", 256);
  const linkedinUrl = readText(formData, "linkedinUrl", 2048);
  const country = readText(formData, "country", 120);
  const city = readText(formData, "city", 120);
  const province = readText(formData, "province", 120);
  const addressLine1 = readText(formData, "addressLine1", 256);
  const postalCode = readText(formData, "postalCode", 32);
  const managerCategory = readText(formData, "managerCategory", 80);
  const managerCategoryColor = readText(formData, "managerCategoryColor", 7);
  const educationRows = normalizeEducationRows(readHistoryRows(formData, "education", {
    institution: 120,
    degree: 120,
    fieldOfStudy: 120,
    location: 160,
    startDate: 7,
    endDate: 7,
    isCurrent: 5,
    description: 5000,
  }, ["location"]));
  const experienceRows = readHistoryRows(formData, "experience", {
    companyName: 160,
    jobTitle: 160,
    location: 160,
    workMode: 10,
    startDate: 7,
    endDate: 7,
    isCurrent: 5,
    description: 5000,
  });
  if (
    expectedRole === "account" &&
    [
      ["birthday", 10],
      ["candidateEmail", 320],
      ["phone", 64],
      ["linkedinUrl", 2048],
      ["managerCategoryColor", 7],
    ].some(([name, maxLength]) => {
      const value = formData.get(String(name));
      return value !== null &&
        (typeof value !== "string" || value.length > Number(maxLength));
    })
  ) {
    return { ...emptyState, error: "One or more profile fields are missing or too long." };
  }
  if (!educationRows || !experienceRows) {
    return {
      ...emptyState,
      error: "History forms are invalid or contain too many entries (maximum 20 each).",
    };
  }

  if (expectedRole !== "account" && password.length < minimumPasswordLength) {
    return {
      ...emptyState,
      error: passwordLengthError(),
    };
  }

  const normalizedLinkedInUrl =
    expectedRole === "account" ? normalizeLinkedInProfile(linkedinUrl) : "";
  // The Add candidate page chooses the LinkedIn status (2026-11-28); a new candidate starts at None.
  const newLinkedInStatus = expectedRole === "account" ? readText(formData, "linkedinStatus", 16) : "";
  // And the Djinni status (2026-12-06); a new candidate starts at None. (2026-12-24) Only a Manager the
  // Super Admin assigned Djinni to sets it; anyone else's new candidate starts at None.
  const sentDjinniStatus = expectedRole === "account" ? readText(formData, "djinniStatus", 16) : "";
  const newDjinniStatus = sentDjinniStatus && await managerCanUseDjinni(actor.id) ? sentDjinniStatus : "";
  // The ticked LinkedIn profile items (2026-12-05, optional): none ticked = not filled in (null).
  const newLinkedInProfileChecks = expectedRole === "account" ? cleanLinkedInProfileChecks(formData.getAll("linkedinProfileChecks")) : null;
  // Application facts and diversity answers can be filled on the Add candidate page too (2026-11-28).
  const newApplicationFacts = expectedRole === "account" ? readApplicationFacts(formData) : null;
  if (expectedRole === "account") {
    if (!isManagerCategoryColor(managerCategoryColor)) {
      return { ...emptyState, error: "Select a valid label color." };
    }
    if (!firstName || !lastName) {
      return {
        ...emptyState,
        error: "Enter the candidate's first and last name.",
      };
    }
    if (candidateEmail && !isValidProfileEmail(candidateEmail)) {
      return { ...emptyState, error: "Enter a valid candidate email address." };
    }
    if (phone && !isValidProfilePhone(phone)) {
      return { ...emptyState, error: "Enter a valid phone number with 7 to 15 digits." };
    }
    if (birthday && !isValidBirthday(birthday)) {
      return { ...emptyState, error: "Enter a valid birthday that is not in the future." };
    }
    if (!isPdfTemplate(pdfTemplate)) {
      return { ...emptyState, error: "Select a valid PDF template." };
    }
    if (normalizedLinkedInUrl === null) {
      return { ...emptyState, error: "Enter a LinkedIn profile as linkedin.com/in/username." };
    }
    if (newLinkedInStatus && !isLinkedInStatus(newLinkedInStatus)) {
      return { ...emptyState, error: "Choose None, Live, Applying or Blocked." };
    }
    if (newDjinniStatus && !isDjinniStatus(newDjinniStatus)) {
      return { ...emptyState, error: "Choose None, Live or Blocked for the Djinni status." };
    }
    if (typeof newApplicationFacts === "string") return { ...emptyState, error: newApplicationFacts };
    const educationError = validateEducationRows(educationRows);
    if (educationError) return { ...emptyState, error: educationError };
    const experienceError = validateExperienceRows(experienceRows);
    if (experienceError) return { ...emptyState, error: experienceError };
  } else if (!loginName) {
    return {
      ...emptyState,
      error: "Enter a name for the staff account.",
    };
  }

  let newCandidateId: string | undefined;
  try {
    if (expectedRole === "account") {
      const facts = typeof newApplicationFacts === "string" ? null : newApplicationFacts;
      const categoryId = await readCandidateCategory(formData);
      const educationEntries = sortProfileHistoryNewestFirst(educationRows)
        .filter(hasHistoryDetails)
        .map((row, sortOrder) => ({
          institution: row.institution ?? "",
          degree: row.degree || null,
          field_of_study: row.fieldOfStudy || null,
          location: row.location || null,
          start_date: toDatabaseMonth(row.startDate),
          end_date: toDatabaseMonth(row.endDate),
          is_current: row.isCurrent === "true",
          description: row.description || null,
          sort_order: sortOrder,
        }));
      const experienceEntries = sortProfileHistoryNewestFirst(experienceRows)
        .filter(hasHistoryDetails)
        .map((row, sortOrder) => ({
          company_name: row.companyName ?? "",
          job_title: row.jobTitle ?? "",
          location: row.location || null,
          work_mode: row.workMode || null,
          start_date: toDatabaseMonth(row.startDate),
          end_date: toDatabaseMonth(row.endDate),
          is_current: row.isCurrent === "true",
          description: row.description || null,
          sort_order: sortOrder,
        }));

      const created = await db.execute(sql`
        with new_user as (
          insert into users (
            role, parent_user_id, display_name, login_name, password_hash, blocked_at, blocked_by
          )
          values ('account', ${actor.id}, null, null, null, now(), ${actor.id}::uuid)
          returning id
        ),
        new_profile as (
          insert into profiles (
            user_id, category_id, manager_category, manager_category_color, first_name, last_name, birthday, pdf_template, candidate_email, phone,
            headline, linkedin_url, country, city, province, address_line_1,
            postal_code, linkedin_status, linkedin_status_changed_at, linkedin_profile_checks,
            djinni_status, djinni_status_changed_at,
            nationality, languages, github_url, portfolio_url, gender, ethnicity,
            veteran_status, disability_status, sexual_orientation, pronouns
          )
          select id,
            coalesce(${categoryId}::uuid, (select id from categories where is_default)), ${managerCategory},
            -- A category with a Super Admin colour decides the label colour (2026-11-28).
            coalesce((select color from categories where id = coalesce(${categoryId}::uuid, (select id from categories where is_default))), ${managerCategoryColor || null}),
            ${firstName}, ${lastName},
            ${birthday || null}::date, ${pdfTemplate},
            ${candidateEmail ? candidateEmail.toLowerCase() : null},
            ${phone || null}, ${headline || null}, ${normalizedLinkedInUrl || null},
            ${country || null}, ${city || null}, ${province || null},
            ${addressLine1 || null}, ${postalCode || null},
            coalesce(${newLinkedInStatus || null}::text, 'none'), now(),
            string_to_array(${newLinkedInProfileChecks?.join(",") || null}::text, ','),
            coalesce(${newDjinniStatus || null}::text, 'none'), now(),
            ${facts?.nationality ?? null}, ${facts?.languages ?? null}, ${facts?.githubUrl ?? null}, ${facts?.portfolioUrl ?? null},
            ${facts?.gender ?? null}, ${facts?.ethnicity ?? null}, ${facts?.veteranStatus ?? null},
            ${facts?.disabilityStatus ?? null}, ${facts?.sexualOrientation ?? null}, ${facts?.pronouns ?? null}
          from new_user
          returning user_id
        ),
        inserted_educations as (
          insert into educations (
            profile_user_id, institution, degree, field_of_study, location, start_date,
            end_date, is_current, description, sort_order
          )
          select new_profile.user_id, entry.institution, entry.degree,
            entry.field_of_study, entry.location, entry.start_date, entry.end_date,
            entry.is_current, entry.description, entry.sort_order
          from new_profile
          cross join jsonb_to_recordset(${JSON.stringify(educationEntries)}::jsonb)
            as entry(
              institution text, degree text, field_of_study text, location text, start_date date,
              end_date date, is_current boolean, description text, sort_order integer
            )
          returning id
        ),
        inserted_experiences as (
          insert into experiences (
            profile_user_id, company_name, job_title, location, work_mode, start_date,
            end_date, is_current, description, sort_order
          )
          select new_profile.user_id, entry.company_name, entry.job_title,
            entry.location, entry.work_mode, entry.start_date, entry.end_date, entry.is_current,
            entry.description, entry.sort_order
          from new_profile
          cross join jsonb_to_recordset(${JSON.stringify(experienceEntries)}::jsonb)
            as entry(
              company_name text, job_title text, location text, work_mode text, start_date date,
              end_date date, is_current boolean, description text, sort_order integer
            )
          returning id
        )
        select user_id from new_profile
      `);
      newCandidateId = (created.rows[0] as { user_id?: string } | undefined)?.user_id;
    } else {
      const passwordHash = await hashPassword(password);
      await db.insert(users).values({
        role: expectedRole,
        parentUserId: actor.id,
        // (2026-12-24) One name, shown and used to sign in (it was "Admin" / "Manager" before).
        displayName: loginName,
        loginName,
        passwordHash,
        loginPasswordSealed: sealLoginPassword(password),
      });
    }
  } catch (error) {
    if (isUniqueViolation(error)) {
      return {
        ...emptyState,
        error:
          expectedRole === "account"
            ? "That candidate email is already in use."
            : "That name is already in use. Names are used to sign in, so each must be different.",
      };
    }
    logUserActionFailure("creating a user", error);
    return {
      ...emptyState,
      error: "The user could not be created. Please try again.",
    };
  }

  revalidatePath("/");
  revalidatePath("/users");
  return {
    error: null,
    userId: newCandidateId,
    success:
      expectedRole === "account"
        ? "Candidate profile created as inactive."
        : `${expectedRole === "admin" ? "Admin" : "Manager"} account created.`,
  };
}

export async function updateCandidateProfileAction(
  _previousState: UserActionState,
  formData: FormData,
): Promise<UserActionState> {
  const actor = await requireUser();
  if (actor.role !== "manager") {
    return {
      ...emptyState,
      error: "Only Managers can update candidate profiles.",
    };
  }

  const userId = readText(formData, "userId", 64);
  if (!isUuid(userId)) {
    return { ...emptyState, error: "Select a valid candidate account." };
  }

  const limits = {
    firstName: 120,
    lastName: 120,
    birthday: 10,
    pdfTemplate: 20,
    candidateEmail: 320,
    phone: 64,
    headline: 256,
    linkedinUrl: 2048,
    country: 120,
    city: 120,
    province: 120,
    addressLine1: 256,
    postalCode: 32,
    managerCategory: 80,
    managerCategoryColor: 7,
  } as const;
  const values = {
    firstName: readText(formData, "firstName", limits.firstName),
    lastName: readText(formData, "lastName", limits.lastName),
    birthday: readText(formData, "birthday", limits.birthday),
    pdfTemplate: readText(formData, "pdfTemplate", limits.pdfTemplate) || defaultPdfTemplate,
    candidateEmail: readText(formData, "candidateEmail", limits.candidateEmail),
    phone: readText(formData, "phone", limits.phone),
    headline: readText(formData, "headline", limits.headline),
    linkedinUrl: readText(formData, "linkedinUrl", limits.linkedinUrl),
    country: readText(formData, "country", limits.country),
    city: readText(formData, "city", limits.city),
    province: readText(formData, "province", limits.province),
    addressLine1: readText(formData, "addressLine1", limits.addressLine1),
    postalCode: readText(formData, "postalCode", limits.postalCode),
    managerCategory: readText(formData, "managerCategory", limits.managerCategory),
    managerCategoryColor: readText(formData, "managerCategoryColor", limits.managerCategoryColor),
    linkedinStatus: readText(formData, "linkedinStatus", 16),
    // (2026-12-24) Only with Djinni assigned by the Super Admin; otherwise the saved status stays as it is.
    djinniStatus: await djinniStatusIfAllowed(actor.id, readText(formData, "djinniStatus", 16)),
    // The ticked LinkedIn profile items (2026-12-05); "" = none ticked (not filled in).
    linkedinProfileChecks: cleanLinkedInProfileChecks(formData.getAll("linkedinProfileChecks"))?.join(",") ?? "",
  };
  const educationRows = normalizeEducationRows(readHistoryRows(formData, "education", {
    institution: 120,
    degree: 120,
    fieldOfStudy: 120,
    location: 160,
    startDate: 7,
    endDate: 7,
    isCurrent: 5,
    description: 5000,
  }, ["location"]));
  const experienceRows = readHistoryRows(formData, "experience", {
    companyName: 160,
    jobTitle: 160,
    location: 160,
    workMode: 10,
    startDate: 7,
    endDate: 7,
    isCurrent: 5,
    description: 5000,
  });
  if (
    Object.entries(limits).some(([name, maxLength]) => {
      const value = formData.get(name);
      return typeof value !== "string" || value.length > maxLength;
    })
  ) {
    return { ...emptyState, error: "One or more profile fields are missing or too long." };
  }
  if (values.linkedinStatus && !isLinkedInStatus(values.linkedinStatus)) {
    return { ...emptyState, error: "Choose Live, Applying or Blocked for the LinkedIn status." };
  }
  if (values.djinniStatus && !isDjinniStatus(values.djinniStatus)) {
    return { ...emptyState, error: "Choose None, Live or Blocked for the Djinni status." };
  }
  if (!isManagerCategoryColor(values.managerCategoryColor)) {
    return { ...emptyState, error: "Select a valid label color." };
  }
  if (!educationRows || !experienceRows) {
    return {
      ...emptyState,
      error: "History forms are invalid or contain too many entries (maximum 20 each).",
    };
  }

  if (!values.firstName || !values.lastName) {
    return {
      ...emptyState,
      error: "Enter the candidate's first and last name.",
    };
  }
  if (values.candidateEmail && !isValidProfileEmail(values.candidateEmail)) {
    return { ...emptyState, error: "Enter a valid candidate email address." };
  }
  if (values.phone && !isValidProfilePhone(values.phone)) {
    return { ...emptyState, error: "Enter a valid phone number with 7 to 15 digits." };
  }
  if (values.birthday && !isValidBirthday(values.birthday)) {
    return { ...emptyState, error: "Enter a valid birthday that is not in the future." };
  }
  if (!isPdfTemplate(values.pdfTemplate)) {
    return { ...emptyState, error: "Select a valid PDF template." };
  }
  const normalizedLinkedInUrl = normalizeLinkedInProfile(values.linkedinUrl);
  if (normalizedLinkedInUrl === null) {
    return { ...emptyState, error: "Enter a LinkedIn profile as linkedin.com/in/username." };
  }
  const educationError = validateEducationRows(educationRows);
  if (educationError) return { ...emptyState, error: educationError };
  const experienceError = validateExperienceRows(experienceRows);
  if (experienceError) return { ...emptyState, error: experienceError };
  const applicationFacts = readApplicationFacts(formData);
  if (typeof applicationFacts === "string") return { ...emptyState, error: applicationFacts };

  try {
    const categoryId = await readCandidateCategory(formData);
    const educationEntries = sortProfileHistoryNewestFirst(educationRows)
      .filter(hasHistoryDetails)
      .map((row, sortOrder) => ({
        institution: row.institution ?? "",
        degree: row.degree || null,
        field_of_study: row.fieldOfStudy || null,
        location: row.location || null,
        start_date: toDatabaseMonth(row.startDate),
        end_date: toDatabaseMonth(row.endDate),
        is_current: row.isCurrent === "true",
        description: row.description || null,
        sort_order: sortOrder,
      }));
    const experienceEntries = sortProfileHistoryNewestFirst(experienceRows)
      .filter(hasHistoryDetails)
      .map((row, sortOrder) => ({
        company_name: row.companyName ?? "",
        job_title: row.jobTitle ?? "",
        location: row.location || null,
        work_mode: row.workMode || null,
        start_date: toDatabaseMonth(row.startDate),
        end_date: toDatabaseMonth(row.endDate),
        is_current: row.isCurrent === "true",
        description: row.description || null,
        sort_order: sortOrder,
      }));
    const results = await neonSql.transaction((tx) => [
      tx`
        update profiles
        set manager_category = ${values.managerCategory},
          -- A category with a Super Admin colour decides the label colour (2026-11-28).
          manager_category_color = coalesce(
            (select color from categories where id = coalesce(${categoryId}::uuid, profiles.category_id)),
            ${values.managerCategoryColor || null}
          ),
          linkedin_status_changed_at = case when ${values.linkedinStatus || null}::text is not null and profiles.linkedin_status is distinct from ${values.linkedinStatus || null}::text then now() else profiles.linkedin_status_changed_at end,
          linkedin_status = coalesce(${values.linkedinStatus || null}::text, profiles.linkedin_status),
          djinni_status_changed_at = case when ${values.djinniStatus || null}::text is not null and profiles.djinni_status is distinct from ${values.djinniStatus || null}::text then now() else profiles.djinni_status_changed_at end,
          djinni_status = coalesce(${values.djinniStatus || null}::text, profiles.djinni_status),
          linkedin_profile_checks = string_to_array(${values.linkedinProfileChecks || null}::text, ','),
          category_id = coalesce(${categoryId}::uuid, category_id),
          first_name = ${values.firstName}, last_name = ${values.lastName},
          birthday = ${values.birthday || null}::date,
          pdf_template = ${values.pdfTemplate},
          candidate_email = ${values.candidateEmail ? values.candidateEmail.toLowerCase() : null},
          phone = ${values.phone || null}, headline = ${values.headline || null},
          linkedin_url = ${normalizedLinkedInUrl || null}, country = ${values.country || null},
          city = ${values.city || null}, province = ${values.province || null},
          address_line_1 = ${values.addressLine1 || null}, postal_code = ${values.postalCode || null},
          updated_at = now()
        where profiles.user_id = ${userId}::uuid
          and exists (
            select 1 from users
            where users.id = profiles.user_id and users.role = 'account'
              and users.parent_user_id = ${actor.id}::uuid and users.deleted_at is null
          )
        returning profiles.user_id
      `,
      tx`
        delete from educations using users
        where educations.profile_user_id = users.id and users.id = ${userId}::uuid
          and users.role = 'account' and users.parent_user_id = ${actor.id}::uuid
          and users.deleted_at is null
      `,
      tx`
        insert into educations (
          profile_user_id, institution, degree, field_of_study, location, start_date,
          end_date, is_current, description, sort_order
        )
        select users.id, entry.institution, entry.degree, entry.field_of_study,
          entry.location, entry.start_date, entry.end_date, entry.is_current, entry.description, entry.sort_order
        from users
        cross join jsonb_to_recordset(${JSON.stringify(educationEntries)}::jsonb)
          as entry(institution text, degree text, field_of_study text, location text, start_date date,
            end_date date, is_current boolean, description text, sort_order integer)
        where users.id = ${userId}::uuid and users.role = 'account'
          and users.parent_user_id = ${actor.id}::uuid and users.deleted_at is null
      `,
      tx`
        delete from experiences using users
        where experiences.profile_user_id = users.id and users.id = ${userId}::uuid
          and users.role = 'account' and users.parent_user_id = ${actor.id}::uuid
          and users.deleted_at is null
      `,
      tx`
        insert into experiences (
          profile_user_id, company_name, job_title, location, work_mode, start_date,
          end_date, is_current, description, sort_order
        )
        select users.id, entry.company_name, entry.job_title, entry.location,
          entry.work_mode, entry.start_date, entry.end_date, entry.is_current, entry.description, entry.sort_order
        from users
        cross join jsonb_to_recordset(${JSON.stringify(experienceEntries)}::jsonb)
          as entry(company_name text, job_title text, location text, work_mode text, start_date date,
            end_date date, is_current boolean, description text, sort_order integer)
        where users.id = ${userId}::uuid and users.role = 'account'
          and users.parent_user_id = ${actor.id}::uuid and users.deleted_at is null
      `,
      // Facts that application forms ask for; a form opened before this section existed leaves them as they are.
      ...(applicationFacts ? [tx`
        update profiles
        set nationality = ${applicationFacts.nationality},
          languages = ${applicationFacts.languages},
          github_url = ${applicationFacts.githubUrl},
          portfolio_url = ${applicationFacts.portfolioUrl},
          gender = ${applicationFacts.gender},
          ethnicity = ${applicationFacts.ethnicity},
          veteran_status = ${applicationFacts.veteranStatus},
          disability_status = ${applicationFacts.disabilityStatus},
          sexual_orientation = ${applicationFacts.sexualOrientation},
          pronouns = ${applicationFacts.pronouns}
        where profiles.user_id = ${userId}::uuid
          and exists (
            select 1 from users
            where users.id = profiles.user_id and users.role = 'account'
              and users.parent_user_id = ${actor.id}::uuid and users.deleted_at is null
          )
      `] : []),
    ]);

    if (results[0].length === 0) {
      return {
        ...emptyState,
        error: "That candidate account was not found in your team or has been deleted.",
      };
    }
  } catch (error) {
    if (isUniqueViolation(error)) {
      return {
        ...emptyState,
        error: "That candidate email is already in use.",
      };
    }
    logUserActionFailure("updating a candidate profile", error);
    return {
      ...emptyState,
      error: "The candidate profile could not be updated. Please try again.",
    };
  }

  revalidatePath("/users");
  revalidatePath("/");
  return { error: null, success: "Candidate profile updated." };
}

export async function updateUserCredentialsAction(
  _previousState: UserActionState,
  formData: FormData,
): Promise<UserActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") {
    return { ...emptyState, error: "Only Super Admin can update other users." };
  }

  const userId = readText(formData, "userId", 64);
  // (2026-12-24) The name is shown and used to sign in: renaming changes both.
  const loginName = readText(formData, "loginName", 120);
  const password = readSecret(formData, "password");
  if (!isUuid(userId)) {
    return { ...emptyState, error: "Select a valid staff account." };
  }
  if (!loginName && !password) {
    return {
      ...emptyState,
      error: "Enter a name or a new password.",
    };
  }
  if (password && password.length < minimumPasswordLength) {
    return {
      ...emptyState,
      error: passwordLengthError("A new password"),
    };
  }

  // The box shows the saved password (Super Admin only): left as it is, nothing about the password
  // changes and nobody is signed out. A password typed the same as the old one only keeps the readable copy.
  let passwordHash: string | undefined;
  let loginPasswordSealed: string | undefined;
  if (password) {
    const [current] = await db
      .select({ passwordHash: users.passwordHash, loginPasswordSealed: users.loginPasswordSealed })
      .from(users)
      .where(and(eq(users.id, userId), sql`${users.role} in ('super_admin', 'admin', 'manager')`))
      .limit(1);
    if (!current) return { ...emptyState, error: "That staff account was not found." };
    const saved = openLoginPassword(current.loginPasswordSealed);
    if (password !== saved) {
      loginPasswordSealed = sealLoginPassword(password);
      const unchanged = saved === null && current.passwordHash ? await verifyPassword(password, current.passwordHash) : false;
      if (!unchanged) passwordHash = await hashPassword(password);
    }
  }

  try {
    const [updatedUser] = await db
      .update(users)
      .set({
        ...(loginName ? { loginName, displayName: loginName } : {}),
        ...(loginPasswordSealed ? { loginPasswordSealed } : {}),
        ...(passwordHash
          ? {
              passwordHash,
              authVersion: sql`${users.authVersion} + 1`,
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(users.id, userId),
          sql`${users.role} in ('super_admin', 'admin', 'manager')`,
        ),
      )
      .returning({ id: users.id });
    // The extension's remembered sign-in check (extension-auth.ts) is not used after this.
    forgetExtensionSignIn(userId);

    if (!updatedUser) {
      return {
        ...emptyState,
        error: "That staff account was not found.",
      };
    }
  } catch (error) {
    if (isUniqueViolation(error)) {
      return {
        ...emptyState,
        error: "That name is already in use. Names are used to sign in, so each must be different.",
      };
    }
    logUserActionFailure("updating staff credentials", error);
    return {
      ...emptyState,
      error: "Credentials could not be updated. Please try again.",
    };
  }

  revalidatePath("/users");
  revalidatePath("/");
  return { error: null, success: "Staff credentials updated." };
}

export async function toggleCandidateAccountStatusAction(
  _previousState: UserActionState,
  formData: FormData,
): Promise<UserActionState> {
  const actor = await requireUser();
  if (actor.role !== "manager") {
    return {
      ...emptyState,
      error: "Only Managers can update candidate account status.",
    };
  }

  const userId = readText(formData, "userId", 64);
  if (!isUuid(userId)) {
    return { ...emptyState, error: "Select a valid candidate account." };
  }

  try {
    const [target] = await db
      .select({ blockedAt: users.blockedAt, deletedAt: users.deletedAt })
      .from(users)
      .where(and(eq(users.id, userId), eq(users.role, "account"), eq(users.parentUserId, actor.id)))
      .limit(1);

    if (!target) {
      return { ...emptyState, error: "That candidate account was not found in your team." };
    }
    if (target.deletedAt) {
      return { ...emptyState, error: "Deleted candidate accounts cannot be reactivated." };
    }
    const setActive = target.blockedAt !== null;
    const [updated] = await db
      .update(users)
      .set({
        blockedAt: setActive ? null : new Date(),
        blockedBy: setActive ? null : actor.id,
        updatedAt: new Date(),
      })
      .where(and(eq(users.id, userId), eq(users.role, "account"), eq(users.parentUserId, actor.id), isNull(users.deletedAt)))
      .returning({ id: users.id });

    if (!updated) {
      return { ...emptyState, error: "That candidate account was not found in your team." };
    }
  } catch (error) {
    logUserActionFailure("toggling a candidate account status", error);
    return {
      ...emptyState,
      error: "The candidate account status could not be updated. Please try again.",
    };
  }

  revalidatePath("/");
  revalidatePath("/users");
  return { error: null, success: "Candidate account status updated." };
}

/** The LinkedIn account signal (Live / Applying / Blocked), set by the candidate's own Manager only. */
export async function setLinkedInStatusAction(
  _previousState: UserActionState,
  formData: FormData,
): Promise<UserActionState> {
  const actor = await requireUser();
  if (actor.role !== "manager") {
    return { ...emptyState, error: "Only Managers can change the LinkedIn status." };
  }
  const userId = readText(formData, "userId", 64);
  const status = readText(formData, "linkedinStatus", 16);
  if (!isUuid(userId)) return { ...emptyState, error: "Select a valid candidate account." };
  if (!isLinkedInStatus(status)) return { ...emptyState, error: "Choose None, Live, Applying or Blocked." };

  try {
    // Only the Manager's own candidates; the date changes only when the status does.
    const updated = await db.execute(sql`
      update profiles
      set linkedin_status_changed_at = case when profiles.linkedin_status is distinct from ${status} then now() else profiles.linkedin_status_changed_at end,
        linkedin_status = ${status},
        updated_at = now()
      from users
      where users.id = profiles.user_id and users.id = ${userId}
        and users.role = 'account' and users.parent_user_id = ${actor.id} and users.deleted_at is null
      returning profiles.user_id
    `);
    if (!updated.rows.length) return { ...emptyState, error: "That candidate account was not found in your team." };
  } catch (error) {
    logUserActionFailure("changing a LinkedIn status", error);
    return { ...emptyState, error: "The LinkedIn status could not be saved. Please try again." };
  }

  revalidatePath("/users");
  return { error: null, success: "LinkedIn status saved." };
}

/**
 * The djinni.co account signal (None / Live / Blocked, 2026-12-06), set by the candidate's own Manager
 * only. Only Live candidates get djinni jobs (Get JD, Generation, the Easy Apply page and pinned panel).
 */
// A sent Djinni status counts only for a Manager the Super Admin assigned Djinni to (asked only when one was sent).
async function djinniStatusIfAllowed(managerId: string, sent: string): Promise<string> {
  return sent && await managerCanUseDjinni(managerId) ? sent : "";
}

export async function setDjinniStatusAction(
  _previousState: UserActionState,
  formData: FormData,
): Promise<UserActionState> {
  const actor = await requireUser();
  if (actor.role !== "manager") {
    return { ...emptyState, error: "Only Managers can change the Djinni status." };
  }
  // (2026-12-24) Only a Manager the Super Admin assigned Djinni to.
  if (!(await managerCanUseDjinni(actor.id))) {
    return { ...emptyState, error: "Djinni is not turned on for you. Ask the Super Admin." };
  }
  const userId = readText(formData, "userId", 64);
  const status = readText(formData, "djinniStatus", 16);
  if (!isUuid(userId)) return { ...emptyState, error: "Select a valid candidate account." };
  if (!isDjinniStatus(status)) return { ...emptyState, error: "Choose None, Live or Blocked." };

  try {
    // Only the Manager's own candidates; the date changes only when the status does.
    const updated = await db.execute(sql`
      update profiles
      set djinni_status_changed_at = case when profiles.djinni_status is distinct from ${status} then now() else profiles.djinni_status_changed_at end,
        djinni_status = ${status},
        updated_at = now()
      from users
      where users.id = profiles.user_id and users.id = ${userId}
        and users.role = 'account' and users.parent_user_id = ${actor.id} and users.deleted_at is null
      returning profiles.user_id
    `);
    if (!updated.rows.length) return { ...emptyState, error: "That candidate account was not found in your team." };
  } catch (error) {
    logUserActionFailure("changing a Djinni status", error);
    return { ...emptyState, error: "The Djinni status could not be saved. Please try again." };
  }

  revalidatePath("/users");
  return { error: null, success: "Djinni status saved." };
}

export async function deleteCandidateAccountAction(
  _previousState: UserActionState,
  formData: FormData,
): Promise<UserActionState> {
  const actor = await requireUser();
  if (actor.role !== "manager") {
    return {
      ...emptyState,
      error: "Only Managers can delete candidate accounts.",
    };
  }

  const userId = readText(formData, "userId", 64);
  if (!isUuid(userId)) {
    return { ...emptyState, error: "Select a valid candidate account." };
  }

  // A candidate is never erased: Delete marks the account read-only and inactive,
  // with its jobs, bids, and history, and is left out of Get JD, Generation, and Apply.
  // Only an inactive candidate can be deleted, so the Manager sets them inactive first.
  try {
    const blocked = await neonSql`
      update users
      set blocked_by = ${actor.id}::uuid,
        deleted_at = now(), auth_version = auth_version + 1, updated_at = now()
      where users.id = ${userId}::uuid
        and users.role = 'account'
        and users.parent_user_id = ${actor.id}::uuid
        and users.deleted_at is null
        and users.blocked_at is not null
      returning users.id
    `;
    if (blocked.length === 0) {
      return {
        ...emptyState,
        error: "Set this candidate inactive before deleting. Or they are not in your team, or already deleted.",
      };
    }
  } catch (error) {
    logUserActionFailure("deleting a candidate account", error);
    return {
      ...emptyState,
      error: "The candidate account could not be deleted. Please try again.",
    };
  }

  revalidatePath("/");
  revalidatePath("/users");
  return { error: null, success: "Candidate deleted. Their profile and history stay read-only; they are no longer used for jobs." };
}

export async function deleteStaffUserAction(
  _previousState: UserActionState,
  formData: FormData,
): Promise<UserActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") {
    return { ...emptyState, error: "Only Super Admin can delete staff users." };
  }

  const userId = readText(formData, "userId", 64);
  const replacementUserId = readText(formData, "replacementUserId", 64);
  if (!isUuid(userId)) {
    return { ...emptyState, error: "Select a valid staff account." };
  }
  if (replacementUserId && !isUuid(replacementUserId)) {
    return { ...emptyState, error: "Select a valid replacement user." };
  }

  let reassignedCount = 0;
  try {
    const [reassigned, deleted] = await neonSql.transaction((tx) => [
      tx`
        update users as child
        set parent_user_id = replacement.id, updated_at = now()
        from users as target
        inner join users as replacement
          on replacement.id = ${replacementUserId || null}::uuid
          and replacement.role = target.role
          and replacement.parent_user_id = target.parent_user_id
          and replacement.id <> target.id
          and replacement.blocked_at is null
        where target.id = ${userId}::uuid
          and target.role in ('admin', 'manager')
          and child.parent_user_id = target.id
          and not exists (
            select 1 from users as blocked_user
            where blocked_user.blocked_by = target.id
          )
        returning child.id
      `,
      tx`
        delete from users as target
        where target.id = ${userId}::uuid
          and target.role in ('admin', 'manager')
          and not exists (
            select 1 from users as child
            where child.parent_user_id = target.id
          )
          and not exists (
            select 1 from users as blocked_user
            where blocked_user.blocked_by = target.id
          )
        returning target.id
      `,
    ]);
    reassignedCount = reassigned.length;

    if (deleted.length === 0) {
      const [target] = await db.execute<{
        role: string;
        hasReports: boolean;
        isBlockAuditor: boolean;
      }>(sql`
        select
          target.role,
          exists (
            select 1 from users as child
            where child.parent_user_id = target.id
          ) as "hasReports",
          exists (
            select 1 from users as blocked_user
            where blocked_user.blocked_by = target.id
          ) as "isBlockAuditor"
        from users as target
        where target.id = ${userId}::uuid
      `).then((result) => result.rows);

      if (!target || !["admin", "manager"].includes(target.role)) {
        return { ...emptyState, error: "That Admin or Manager was not found." };
      }
      if (target.hasReports && !replacementUserId) {
        return {
          ...emptyState,
          error: "Choose an active peer to receive this user's reports.",
        };
      }
      if (target.hasReports && reassigned.length === 0) {
        return {
          ...emptyState,
          error:
            "The selected replacement is unavailable or not an eligible peer. Refresh and choose another active peer.",
        };
      }
      if (target.isBlockAuditor) {
        return {
          ...emptyState,
          error:
            "This user is recorded as the blocker for another account. Resolve that audit reference before deleting them.",
        };
      }
      return {
        ...emptyState,
        error: "This account could not be deleted. Refresh and try again.",
      };
    }
  } catch (error) {
    logUserActionFailure("deleting a staff user", error);
    return {
      ...emptyState,
      error: isForeignKeyViolation(error)
        ? "This account could not be deleted because related records still depend on it."
        : "This account could not be deleted. Please try again.",
    };
  }

  revalidatePath("/");
  revalidatePath("/users");
  return {
    error: null,
    success: reassignedCount
      ? `Staff account deleted; ${reassignedCount} direct report(s) reassigned to the selected peer.`
      : "Staff account permanently deleted.",
  };
}

function readText(formData: FormData, name: string, maxLength: number): string {
  const value = formData.get(name);
  return typeof value === "string" && value.length <= maxLength
    ? value.trim()
    : "";
}

function readSecret(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" && value.length <= 1024 ? value : "";
}

function readHistoryRows(
  formData: FormData,
  prefix: string,
  fieldLimits: Record<string, number>,
  // Boxes added later (education location, 2026-12-10): a form opened before them sends none, read as empty.
  optionalFields: string[] = [],
): Record<string, string>[] | null {
  const fields: [string, string[]][] = [];
  for (const [name, maxLength] of Object.entries(fieldLimits)) {
    const rawValues = formData.getAll(
      `${prefix}${name[0]?.toUpperCase()}${name.slice(1)}`,
    );
    if (rawValues.length > 20) return null;
    const values: string[] = [];
    for (const value of rawValues) {
      if (typeof value !== "string" || value.length > maxLength) return null;
      values.push(value.trim());
    }
    fields.push([name, values]);
  }
  const rowCount = fields[0]?.[1].length ?? 0;
  for (const field of fields) {
    if (field[1].length === 0 && optionalFields.includes(field[0])) field[1] = Array<string>(rowCount).fill("");
  }
  if (fields.some(([, values]) => values.length !== rowCount)) return null;

  return Array.from({ length: rowCount }, (_, index) =>
    Object.fromEntries(fields.map(([name, values]) => [name, values[index]])),
  );
}

function normalizeEducationRows(
  rows: Record<string, string>[] | null,
): Record<string, string>[] | null {
  return rows?.map((row) => {
    row.isCurrent = "false";
    return row;
  }) ?? null;
}

// An entry with anything typed in it. Such an entry must have its employer and job title (experience)
// or its institution (education); the form asks for them before sending (2026-12-10). Empty entries are left out.
function hasHistoryDetails(row: Record<string, string>): boolean {
  return Object.entries(row).some(([key, value]) => key !== "isCurrent" && value !== "") || row.isCurrent === "true";
}

function validateEducationRows(rows: Record<string, string>[]): string | null {
  for (const [index, row] of rows.entries()) {
    if (!hasHistoryDetails(row)) continue;
    if (!row.institution) {
      return `Enter an institution for education entry ${index + 1}.`;
    }
    const dateError = validateHistoryDates(row, index, "education");
    if (dateError) return dateError;
  }
  return null;
}

function validateExperienceRows(rows: Record<string, string>[]): string | null {
  for (const [index, row] of rows.entries()) {
    if (!hasHistoryDetails(row)) continue;
    if (!row.companyName || !row.jobTitle) {
      return `Enter both an employer and job title for experience entry ${index + 1}.`;
    }
    if (row.workMode && !["remote", "hybrid", "onsite"].includes(row.workMode)) {
      return `Choose Remote, Hybrid or Onsite as the work mode for experience entry ${index + 1}.`;
    }
    const dateError = validateHistoryDates(row, index, "experience");
    if (dateError) return dateError;
  }
  return null;
}

function validateHistoryDates(
  row: Record<string, string>,
  index: number,
  label: string,
): string | null {
  const startDate = row.startDate ?? "";
  const endDate = row.endDate ?? "";
  const isCurrent = row.isCurrent === "true";
  if (startDate && !isValidProfileMonth(startDate)) {
    return `Enter a valid start month for ${label} entry ${index + 1}.`;
  }
  if (endDate && !isValidProfileMonth(endDate)) {
    return `Enter a valid end month for ${label} entry ${index + 1}.`;
  }
  if (isCurrent && endDate) {
    return `Clear the end month for current ${label} entry ${index + 1}.`;
  }
  if (
    startDate &&
    endDate &&
    (profileMonthOrdinal(endDate) ?? 0) < (profileMonthOrdinal(startDate) ?? 0)
  ) {
    return `The end month cannot be before the start month for ${label} entry ${index + 1}.`;
  }
  if (row.isCurrent !== "true" && row.isCurrent !== "false") {
    return `Invalid current status for ${label} entry ${index + 1}.`;
  }
  return null;
}

function toDatabaseMonth(value: string): string | null {
  if (!value) return null;
  const [month, year] = value.split("/");
  return `${year}-${month}-01`;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505"
  );
}

function isForeignKeyViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23503"
  );
}

function logUserActionFailure(stage: string, error: unknown): void {
  const code =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
      ? error.code
      : error instanceof Error
        ? error.name
        : "unknown";
  console.error(`User action failed while ${stage} (code: ${code}).`);
}

async function readCandidateCategory(formData: FormData): Promise<string | null> {
  const value = formData.get("candidateCategoryId");
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !isUuid(value)) throw new Error("Invalid category.");
  const [category] = await db.select({ id: categories.id }).from(categories).where(eq(categories.id, value)).limit(1);
  if (!category) throw new Error("Select an existing category.");
  return category.id;
}
