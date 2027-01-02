import axios from "axios";
import { AuthService } from "./AuthService";
import Config from "./Config";
import type { ListPreference } from "./ListTriage";

export interface ResourceType {
  id: string;
  name: string;
  namespaced: boolean;
  isCrd: boolean;
  group: string;
  deletable: boolean;
}

export interface UserSelections {
  selectedIds: string[];
  listPreferences: Record<string, ListPreference>;
}

export class ResourceService {
  private static availableTypesPromise: Promise<ResourceType[]> | null = null;
  private static selectionsPromise: Promise<UserSelections> | null = null;

  /**
   * Resource catalog, memoized for the palette and the details dialog. Pass
   * `force` when the caller needs the live catalog (e.g. after a CRD scan).
   */
  static async getAvailableTypes(
    force: boolean = false,
  ): Promise<ResourceType[]> {
    if (force) {
      ResourceService.availableTypesPromise = null;
    }
    if (!ResourceService.availableTypesPromise) {
      const request = (async () => {
        const response = await axios.get(
          `${(await Config.get()).SERVER_URL}/resources/types`,
          await AuthService.getAuthHeader(),
        );
        return response.data.types || [];
      })();
      ResourceService.availableTypesPromise = request.catch((error) => {
        ResourceService.availableTypesPromise = null;
        throw error;
      });
    }
    return ResourceService.availableTypesPromise;
  }

  /** Drop the memoized catalog (used by tests and after a forced refresh). */
  static clearAvailableTypesCache(): void {
    ResourceService.availableTypesPromise = null;
  }

  /**
   * User selections payload, memoized so the store and the list preferences
   * service share a single GET per page load.
   */
  static async getSelections(): Promise<UserSelections> {
    if (!ResourceService.selectionsPromise) {
      const request = (async () => {
        const response = await axios.get(
          `${(await Config.get()).SERVER_URL}/resources/selections`,
          await AuthService.getAuthHeader(),
        );
        const data = response.data || {};
        return {
          selectedIds: data.selectedIds || [],
          listPreferences: data.listPreferences || {},
        };
      })();
      ResourceService.selectionsPromise = request.catch((error) => {
        ResourceService.selectionsPromise = null;
        throw error;
      });
    }
    return ResourceService.selectionsPromise;
  }

  /** Drop the memoized selections payload (used by tests and after saves). */
  static clearSelectionsCache(): void {
    ResourceService.selectionsPromise = null;
  }

  static async getUserSelections(): Promise<string[]> {
    return (await ResourceService.getSelections()).selectedIds;
  }

  static async saveUserSelections(selectedIds: string[]): Promise<void> {
    await axios.put(
      `${(await Config.get()).SERVER_URL}/resources/selections`,
      { selectedIds },
      await AuthService.getAuthHeader(),
    );
    ResourceService.clearSelectionsCache();
  }

  static async getUserListPreferences(): Promise<
    Record<string, ListPreference>
  > {
    return (await ResourceService.getSelections()).listPreferences;
  }

  static async saveUserListPreferences(
    listPreferences: Record<string, ListPreference>,
  ): Promise<void> {
    await axios.put(
      `${(await Config.get()).SERVER_URL}/resources/selections`,
      { listPreferences },
      await AuthService.getAuthHeader(),
    );
    ResourceService.clearSelectionsCache();
  }

  static async refreshTypes(): Promise<ResourceType[]> {
    const response = await axios.post(
      `${(await Config.get()).SERVER_URL}/resources/refresh`,
      {},
      await AuthService.getAuthHeader(),
    );
    const types: ResourceType[] = response.data.types || [];
    ResourceService.availableTypesPromise = Promise.resolve(types);
    return types;
  }

  static async getDataUrl(
    type: string,
    force: boolean = false,
  ): Promise<string> {
    const base = `${(await Config.get()).SERVER_URL}/resources/data/${type}`;
    return force ? `${base}?force=true` : base;
  }
}
