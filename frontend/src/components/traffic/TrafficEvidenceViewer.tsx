// components/traffic/TrafficEvidenceViewer.tsx — 证据查看器的 Modal 封装。
// CapturedTrafficViewer(详情+大报文分页)按 bindingId 开合;bindingId 为 null 表示关闭。
import { useFindingTrafficStore } from "../../stores/useFindingTrafficStore";
import Modal from "../common/Modal";
import CapturedTrafficViewer from "./CapturedTrafficViewer";

interface TrafficEvidenceViewerProps {
  findingId: string;
  bindingId: string | null;
  onClose: () => void;
}

export default function TrafficEvidenceViewer({ findingId, bindingId, onClose }: TrafficEvidenceViewerProps) {
  const detailLoading = useFindingTrafficStore((s) => s.detailLoading);
  return (
    <Modal
      open={bindingId !== null}
      onClose={onClose}
      title={bindingId !== null ? `流量证据 #${bindingId}${detailLoading ? "（加载中…）" : ""}` : "流量证据"}
      width="72rem"
    >
      <CapturedTrafficViewer findingId={findingId} bindingId={bindingId} />
    </Modal>
  );
}
