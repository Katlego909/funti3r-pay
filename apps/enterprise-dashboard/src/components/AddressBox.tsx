import { HiOutlineArrowTopRightOnSquare } from 'react-icons/hi2';
import { CopyButton, EXPLORER } from '@funti3r/ui';

/** A Stellar address in the wallet section's grey box, with copy and explorer buttons. */
export default function AddressBox({ address, onExplorer = true }: { address: string; onExplorer?: boolean }): JSX.Element {
  return (
    <div className="address-box">
      <code className="address">{address}</code>
      <CopyButton text={address} title="Copy address" size={15} style={{ padding: '2px 4px', flexShrink: 0 }} />
      {onExplorer && (
        <a
          href={`${EXPLORER}/account/${address}`}
          target="_blank"
          rel="noopener noreferrer"
          title="View on Stellar Explorer"
          className="address-box-link"
        >
          <HiOutlineArrowTopRightOnSquare size={15} />
        </a>
      )}
    </div>
  );
}
