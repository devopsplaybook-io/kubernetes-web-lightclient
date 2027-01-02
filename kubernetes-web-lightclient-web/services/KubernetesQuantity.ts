// Re-export the shared Kubernetes quantity implementation from the server
// package so both runtimes keep identical parsing and formatting.
export {
  FormatKiB,
  FormatMillicores,
  ParseCpuToMillicores,
  ParseKubernetesQuantity,
  ParseMemoryToKiB,
} from "../../kubernetes-web-lightclient-server/src/shared/KubernetesQuantity";
