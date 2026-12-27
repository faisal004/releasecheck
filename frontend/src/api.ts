const API_URL = import.meta.env.VITE_API_URL || '/graphql';

export type Status = 'planned' | 'ongoing' | 'done';

export interface ReleaseSummary {
  id: string;
  name: string;
  date: string;
  status: Status;
}

export interface Release extends ReleaseSummary {
  additionalInfo: string | null;
  steps: { id: string; label: string; completed: boolean }[];
}

const RELEASE_FIELDS = 'id name date status additionalInfo steps { id label completed }';

async function request<T>(query: string, variables: object = {}): Promise<T> {
  let body: { data?: T; errors?: { message: string }[] };
  try {
    const response = await fetch(API_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    body = await response.json();
  } catch {
    throw new Error('Could not reach the server. Please try again.');
  }
  if (body.errors?.length) throw new Error(body.errors[0].message);
  if (!body.data) throw new Error('The server returned an unexpected response.');
  return body.data;
}

const PAGE_SIZE = 20;

export async function listReleases(
  offset: number,
): Promise<{ releases: ReleaseSummary[]; hasMore: boolean }> {
  // One extra release shows whether there is another page.
  const data = await request<{ releases: ReleaseSummary[] }>(
    `query Releases($limit: Int!, $offset: Int!) {
      releases(limit: $limit, offset: $offset) { id name date status }
    }`,
    { limit: PAGE_SIZE + 1, offset },
  );
  return {
    releases: data.releases.slice(0, PAGE_SIZE),
    hasMore: data.releases.length > PAGE_SIZE,
  };
}

export async function getRelease(id: string): Promise<Release | null> {
  const data = await request<{ release: Release | null }>(
    `query Release($id: ID!) { release(id: $id) { ${RELEASE_FIELDS} } }`,
    { id },
  );
  return data.release;
}

export async function createRelease(input: {
  name: string;
  date: string;
  additionalInfo: string;
}): Promise<string> {
  const data = await request<{ createRelease: { id: string } }>(
    'mutation CreateRelease($input: CreateReleaseInput!) { createRelease(input: $input) { id } }',
    { input },
  );
  return data.createRelease.id;
}

export async function updateAdditionalInfo(id: string, additionalInfo: string): Promise<Release> {
  const data = await request<{ updateAdditionalInfo: Release }>(
    `mutation UpdateAdditionalInfo($id: ID!, $additionalInfo: String) {
      updateAdditionalInfo(id: $id, additionalInfo: $additionalInfo) { ${RELEASE_FIELDS} }
    }`,
    { id, additionalInfo },
  );
  return data.updateAdditionalInfo;
}

export async function setStepCompleted(
  id: string,
  stepId: string,
  completed: boolean,
): Promise<Release> {
  const data = await request<{ setStepCompleted: Release }>(
    `mutation SetStepCompleted($id: ID!, $stepId: ID!, $completed: Boolean!) {
      setStepCompleted(id: $id, stepId: $stepId, completed: $completed) { ${RELEASE_FIELDS} }
    }`,
    { id, stepId, completed },
  );
  return data.setStepCompleted;
}

export async function deleteRelease(id: string): Promise<void> {
  await request('mutation DeleteRelease($id: ID!) { deleteRelease(id: $id) }', { id });
}
