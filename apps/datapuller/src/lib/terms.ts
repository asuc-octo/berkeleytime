import { Logger } from "tslog";

import { ITermItem } from "@repo/common/models";
import { Term, TermsAPI } from "@repo/sis-api/terms";

import { classifyError, requireFields } from "../shared/errors";

const formatTerm = (term: Term) => {
  const academicCareerCode = term.academicCareer?.code;
  const temporalPosition = term.temporalPosition as
    | "Current"
    | "Past"
    | "Future"
    | undefined;
  const id = term.id;
  const name = term.name;
  const academicYear = term.academicYear;
  const beginDate = term.beginDate;
  const endDate = term.endDate;

  requireFields("term", {
    academicCareerCode,
    temporalPosition,
    id,
    name,
    academicYear,
    beginDate,
    endDate,
  });

  const output: ITermItem = {
    academicCareerCode: academicCareerCode!,
    temporalPosition: temporalPosition!,
    id: id!,
    name: name!,
    academicYear: academicYear!,
    beginDate: beginDate!,
    endDate: endDate!,
    hasCatalogData: false,
    weeksOfInstruction: term.weeksOfInstruction,
    holidayScheduleCode: term.holidaySchedule?.code,
    censusDate: term.censusDate,
    fullyEnrolledDeadline: term.fullyEnrolledDeadline,
    fullyGradedDeadline: term.fullyGradedDeadline,
    cancelDeadline: term.cancelDeadline,
    withdrawNoPenaltyDeadline: term.withdrawNoPenaltyDeadline,
    degreeConferDate: term.degreeConferDate,
    selfServicePlanBeginDate: term.selfServicePlanBeginDate,
    selfServicePlanEndDate: term.selfServicePlanEndDate,
    selfServiceEnrollBeginDate: term.selfServiceEnrollBeginDate,
    selfServiceEnrollEndDate: term.selfServiceEnrollEndDate,
    sessions: term.sessions?.map((session) => ({
      temporalPosition: session.temporalPosition! as
        | "Current"
        | "Past"
        | "Future",
      id: session.id!,
      name: session.name!,
      beginDate: session.beginDate!,
      endDate: session.endDate!,
      weeksOfInstruction: session.weeksOfInstruction,
      holidaySchedule: session.holidaySchedule?.code,
      censusDate: session.censusDate,
      sixtyPercentPoint: session.sixtyPercentPoint,
      openEnrollmentDate: session.openEnrollmentDate,
      enrollBeginDate: session.enrollBeginDate,
      enrollEndDate: session.enrollEndDate,
      waitListEndDate: session.waitListEndDate,
      fullyEnrolledDeadline: session.fullyEnrolledDeadline,
      dropDeletedFromRecordDeadline: session.dropDeletedFromRecordDeadline,
      dropRetainedOnRecordDeadline: session.dropRetainedOnRecordDeadline,
      dropWithPenaltyDeadline: session.dropWithPenaltyDeadline,
      cancelDeadline: session.cancelDeadline,
      withdrawNoPenaltyDeadline: session.withdrawNoPenaltyDeadline,
      withdrawWithPenaltyDeadline: session.withdrawWithPenaltyDeadline,
      timePeriods: session.timePeriods?.map((timePeriod) => ({
        periodDescription: timePeriod.period.description!,
        endDate: timePeriod.endDate,
      })),
    })),
  };

  return output;
};

/**
 * Fetch all nearby terms denoted by the "Previous", "Current", and "Next" temporal positions.
 */
export const getNearbyTerms = async (
  logger: Logger<unknown>,
  id: string,
  key: string
) => {
  const termsAPI = new TermsAPI();
  const headers = {
    app_id: id,
    app_key: key,
  };

  const temporalPositions = ["Previous", "Current", "Next"] as const;

  const terms: ITermItem[] = [];

  for (const temporalPosition of temporalPositions) {
    logger.trace(`Fetching "${temporalPosition}" terms...`);

    const response = await termsAPI.v2.getByTermsUsingGet(
      { "temporal-position": temporalPosition },
      { headers }
    );

    // TODO: Filter out redundant terms
    if (response.error) throw response.error;
    const responseTerms = response.data.response.terms;
    if (!responseTerms) continue;

    terms.push(...responseTerms.map(formatTerm));

    if (temporalPosition === "Next") {
      // we need to fetch Summer and Fall terms at the same time (both begin enrollment during the Spring)
      const secondResponse = await termsAPI.v2.getByTermsUsingGet(
        {
          "temporal-position": "Next",
          "as-of-date": responseTerms[0].endDate,
        },
        { headers }
      );
      if (secondResponse.error) throw secondResponse.error;
      const secondResponseTerms = secondResponse.data.response.terms;
      if (!secondResponseTerms) continue;
      terms.push(...secondResponseTerms.map(formatTerm));
    }
  }

  logger.info(`Fetched ${terms.length} nearby terms...`);

  return terms;
};

/**
 * Recursively fetch all terms.
 */
export const getAllTerms = async (
  logger: Logger<unknown>,
  id: string,
  key: string
) => {
  const termsAPI = new TermsAPI();
  const headers = {
    app_id: id,
    app_key: key,
  };

  const terms: ITermItem[] = [];

  logger.trace(`Fetching initial terms...`);

  const initialResponse = await termsAPI.v2.getByTermsUsingGet(
    {
      "temporal-position": "Next",
    },
    {
      headers,
    }
  );

  if (initialResponse.error) throw initialResponse.error;
  const initialTerms = initialResponse.data.response.terms;
  if (!initialTerms) throw new Error("No initial terms found");

  terms.push(...initialTerms.map(formatTerm));

  // we need to fetch Summer and Fall terms at the same time (both begin enrollment during the Spring)
  const secondResponse = await termsAPI.v2.getByTermsUsingGet(
    { "temporal-position": "Next", "as-of-date": initialTerms[0].endDate },
    { headers }
  );
  if (secondResponse.error) throw secondResponse.error;
  const secondInitialTerms = secondResponse.data.response.terms;
  if (secondInitialTerms) {
    terms.push(...secondInitialTerms.map(formatTerm));
  }

  logger.info(`Fetched ${terms.length} initial terms...`);

  let currentTerm = terms[0];

  logger.trace(`Fetching remaining terms...`);

  while (currentTerm) {
    try {
      if (!currentTerm.beginDate)
        throw new Error(`No "beginDate" found for term ${currentTerm.id}`);

      const currentResponse = await termsAPI.v2.getByTermsUsingGet(
        {
          "temporal-position": "Previous",
          "as-of-date": currentTerm.beginDate,
        },
        {
          headers,
        }
      );

      if (currentResponse.error) throw currentResponse.error;
      const currentTerms = currentResponse.data.response.terms;
      if (!currentTerms) break;

      const additionalTerms = currentTerms.map(formatTerm);
      terms.push(...additionalTerms);
      currentTerm = additionalTerms[0];
    } catch (error: unknown) {
      const failure = classifyError(error);
      if (failure.httpStatus === 404) break;
      throw failure;
    }
  }

  logger.info(`Fetched ${terms.length} total terms...`);

  return terms;
};
